/**
 * Specific geometry, sheet-metal, surfacing, sketch, and powertrain refusal rules
 * extracted from `diagnostics.ts` to keep both files lean and cycle-free.
 */

type DiagnosticLoc = { readonly line?: number; readonly statement?: string };

export interface GeometryRefusalResult {
  readonly kind: 'geometry_refused' | 'invalid_params' | 'unknown_reference';
  readonly severity: 'error';
  readonly message: string;
  readonly line?: number;
  readonly statement?: string;
  readonly brokenRef?: {
    readonly refKind: 'face' | 'edge';
    readonly missingRef: string;
    readonly featureKind: string;
    readonly targetBody?: string;
    readonly candidates: readonly string[];
  };
  readonly remediation: {
    readonly action: 'adjust_value' | 'replace_reference';
    readonly parameter?: string;
    readonly suggestedParameter?: string;
    readonly suggestedValue?: number;
    readonly candidates?: readonly string[];
    readonly hint: string;
  };
}

const REDUCE_50_KERNEL_CODES: ReadonlySet<string> = new Set([
  'SHELL_NO_HOLLOW', 'OFFSET_FOLDS', 'BEND_DOES_NOT_FIT', 'BEND_ANGLE', 'FLANGES_COLLIDE',
  'EDGE_NOT_SHEET', 'RELIEF_REQUIRED', 'SHEET_IN_PIECES', 'NO_OPPOSING_SKIN',
  'FLAT_CUT_OUTSIDE_SHEET', 'PLATES_DO_NOT_MATE', 'TABS_DO_NOT_FIT', 'TABS_OVERLAP',
  'SLOTS_OVERLAP', 'SLOT_OUTSIDE_FACE', 'SLOT_TOO_DEEP', 'TAB_EXCEEDS_SLOT',
  'TANGENT_FACES', 'VERTEX_BLEND_UNSUPPORTED', 'FILLET_BUDGET_EXCEEDED', 'SHELL_FACE_KIND',
]);

const TAB_SLOT_JOINERY_CODES: ReadonlySet<string> = new Set([
  'PLATES_DO_NOT_MATE', 'TABS_DO_NOT_FIT', 'TABS_OVERLAP', 'SLOTS_OVERLAP',
  'SLOT_OUTSIDE_FACE', 'SLOT_TOO_DEEP', 'TAB_EXCEEDS_SLOT',
]);

const SWEEP_REFUSAL_CODES: ReadonlySet<string> = new Set([
  'OPEN_SWEEP_RAIL', 'OPEN_SWEEP_CLEARANCE', 'OPEN_SWEEP_PROFILE', 'OPEN_SWEEP_BREP',
  'SWEEP_SECTION_LAW', 'SWEEP_SELF_INTERSECTS', 'SWEEP_GUIDE', 'SWEEP_FRENET',
  'SWEEP_BINORMAL', 'SWEEP_FIXED_FRAME', 'APPROX_TOLERANCE_NOT_MET',
]);

const DOGBONE_CORNER_CODES: ReadonlySet<string> = new Set([
  'DOGBONE_DOES_NOT_FIT', 'CORNER_NOT_CONCAVE', 'CORNER_NOT_SQUARE',
  'CORNER_NOT_CLEAR', 'CORNER_NOT_A_JOINT',
]);

const FULL_ROUND_CODES: ReadonlySet<string> = new Set([
  'FULL_ROUND_NOT_CLEAR', 'FULL_ROUND_FACE', 'FULL_ROUND_PICK',
]);

function collectBracketCodes(
  msg: string,
  structuredCode?: string,
): { readonly codes: ReadonlySet<string>; readonly hasUpperCode: boolean } {
  const codes = new Set<string>();
  let hasUpperCode = false;
  for (const m of msg.matchAll(/\[([A-Za-z][A-Za-z0-9_]{3,})\]/g)) {
    const raw = m[1];
    if (raw === raw.toUpperCase()) hasUpperCode = true;
    codes.add(raw.toUpperCase());
  }
  if (structuredCode) {
    const upper = structuredCode.trim().toUpperCase();
    if (upper.length >= 4) {
      codes.add(upper);
    }
  }
  return { codes, hasUpperCode };
}

function hasAnyBracketCode(codes: ReadonlySet<string>, target: ReadonlySet<string>): boolean {
  for (const c of codes) {
    if (target.has(c)) return true;
  }
  return false;
}

function isReduce50KernelCode(code: string): boolean {
  return (
    REDUCE_50_KERNEL_CODES.has(code) ||
    code.startsWith('PERFORATE_') ||
    code.startsWith('GUSSET_')
  );
}

const LEXER_PARSER_SYNTAX_RE = /^(?:Line\s+\d+(?:,\s*Col\s+\d+)?:\s*)?(?:Unrecognized statement\b|Syntax error:|Unexpected\s+(?:extra|token|character|end)\b|Unterminated\s+)/i;

/**
 * Matches known specific geometry/semantic refusal messages before falling back
 * to the generic `buildGeometryRefusedDiagnostic` (`reduce_50`) handler.
 * Returns `null` when no specific rule matches.
 */
export function matchSpecificGeometryRefusal(
  msg: string,
  loc: DiagnosticLoc,
  structuredCode?: string,
  hasStructuredLimit?: boolean,
): GeometryRefusalResult | null {
  if (LEXER_PARSER_SYNTAX_RE.test(msg)) return null;
  const { codes, hasUpperCode } = collectBracketCodes(msg, structuredCode);
  const geomRefused = (hint: string, parameter?: string, suggestedValue?: number): GeometryRefusalResult => ({
    kind: 'geometry_refused',
    severity: 'error',
    message: msg,
    ...loc,
    remediation: {
      action: 'adjust_value',
      ...(parameter ? { parameter } : {}),
      ...(suggestedValue !== undefined ? { suggestedValue } : {}),
      hint,
    },
  });
  const invalidParam = (hint: string, parameter?: string): GeometryRefusalResult => ({
    kind: 'invalid_params',
    severity: 'error',
    message: msg,
    ...loc,
    remediation: parameter ? { action: 'adjust_value', parameter, hint } : { action: 'adjust_value', hint },
  });

  // #5918: Legacy & invalid/duplicate shell open= tokens (never emit reduce_50 on thickness t).
  const unknownShellOpen = msg.match(/\bUnknown shell open face "([^"]+)"/i);
  if (unknownShellOpen) {
    const cands = ['top', 'bottom', 'front', 'back', 'left', 'right'];
    return {
      kind: 'unknown_reference',
      severity: 'error',
      message: msg,
      ...loc,
      brokenRef: { refKind: 'face', missingRef: unknownShellOpen[1], featureKind: 'shell', candidates: cands },
      remediation: {
        action: 'replace_reference',
        candidates: cands,
        hint: `Replace unknown shell open face "${unknownShellOpen[1]}" with a valid direction (${cands.join(', ')} or none).`,
      },
    };
  }
  if (/\bDuplicate shell open face\b/i.test(msg)) {
    return invalidParam('Remove duplicate face names from shell open=[...].', 'open');
  }
  const legacyShellMissing = msg.match(/Could not find "([^"]+)" face on "([^"]+)" for shell/i);
  if (legacyShellMissing) {
    const [, missingRef, targetBody] = legacyShellMissing;
    return {
      kind: 'unknown_reference',
      severity: 'error',
      message: msg,
      ...loc,
      brokenRef: { refKind: 'face', missingRef, featureKind: 'shell', targetBody, candidates: [] },
      remediation: {
        action: 'replace_reference',
        hint: `Face "${missingRef}" does not exist on "${targetBody}"; pick an existing planar face direction (e.g. front/back/top/bottom).`,
      },
    };
  }

  // #5918: sheet_bead path outside sheet skin (never suggest reducing depth by 50%).
  if (codes.has('BEAD_OUT_OF_FACE')) {
    return geomRefused(
      'Adjust bead path coordinates or reduce width w so the bead centerline and half-width stay inside the selected sheet face boundary.',
      'path',
    );
  }

  // #5865: belt wheels referencing mismatched or conflicting drive rows.
  if (/\bbelt wheels\b.*\bmust share the same drive row\b/i.test(msg) || /\bDrive row "[^"]+" is already defined with different dimensions\b/i.test(msg)) {
    return invalidParam(
      'Match inline pulley/sprocket belt dimensions (belt_w/thickness/pitch/etc.) or give each distinct belt spec its own row="<id>".',
      'row',
    );
  }

  // #5943 / #6088: loft sections not strictly monotonic along sketch plane normal.
  if (/\bsections\[\d+\]\s+must lie above\s+sections\[\d+\]/i.test(msg)) {
    return invalidParam(
      'Reorder loft sections in strictly monotonic order along the loft axis (ascending x for yz, ascending or descending y for xz, ascending z for xy).',
    );
  }

  // #6033: dome h=/wall= domain & range violations (never syntax_error).
  const domeRange = msg.match(/\bdome\s+(h|wall)\s*\([^)]*\)\s*(?:must satisfy|leaves degenerate)/i);
  if (domeRange) {
    const param = domeRange[1].toLowerCase();
    return invalidParam(
      param === 'h'
        ? 'Adjust dome h so 0 < h <= r.'
        : 'Adjust dome wall so 0 < wall < min(h, r) with a valid inner opening.',
      param,
    );
  }

  // #6001: Sketch GCS solver conflicts / divergence (never syntax_error).
  const gcsMatch = msg.match(/\bGCS solver failed on sketch "([^"]+)"\s*\[status=([a-z_]+)/i);
  if (gcsMatch) {
    const [, skName, status] = gcsMatch;
    const conflictIds = msg.match(/\(conflicting:\s*([^)]+)\)/i)?.[1]?.trim();
    return geomRefused(
      conflictIds
        ? `Remove or reconcile conflicting constraints (${conflictIds}) on sketch "${skName}" (status=${status}).`
        : `Resolve ${status} geometric constraints on sketch "${skName}" (check fixed anchors and redundant/contradictory distances).`,
      'constrain',
    );
  }

  // #5940 & sketch loop diagnostics: open-curve extrude/revolve/loft, self-intersection, zero-area loops, hole containment, and spline+mirror.
  if (/\bCannot (?:extrude|revolve|loft) open path sketch\b/i.test(msg)) {
    const coordHint = msg.match(/open endpoints at\s+(\([^)]+\)\s+and\s+\([^)]+\)\s+mm(?:\s*\(gap\s+[0-9.]+\s+mm)?)/i)?.[1];
    if (/\buse polygon \[\[\.\.\.\]\]/i.test(msg)) {
      return geomRefused(
        coordHint
          ? `Close the path between ${coordHint}) by using polygon [[...]] (or repeat the first point at the end of path [[...]]), or use sweep / thin_extrude for open paths.`
          : 'Use polygon [[...]] (or repeat the first point at the end of path [[...]]) to form a closed loop, or use sweep / thin_extrude for open paths.',
      );
    }
    return geomRefused(
      coordHint
        ? `Close the sketch between ${coordHint}) by adding "close" (or close=chord|x-axis|y-axis), or use sweep / thin_extrude for open paths.`
        : 'Close the sketch (e.g. close=chord|x-axis|y-axis or close) for extrude, or use thin_extrude / sweep for open paths.',
    );
  }
  const selfCrossMatch = msg.match(/\bhas self-intersecting\b[\s\S]*?\bcrossing at\s+(\([^)]+\))\s+mm/i);
  if (selfCrossMatch) {
    return geomRefused(
      `Remove the self-intersection at ${selfCrossMatch[1]} mm by reordering polygon/loop vertices or splitting into non-overlapping regions.`,
    );
  }
  const zeroAreaMatch = msg.match(/\bhas a zero-area degenerate\b[\s\S]*?\bnear\s+(\([^)]+\))\s+mm/i);
  if (zeroAreaMatch) {
    return geomRefused(
      `Loop encloses zero area near ${zeroAreaMatch[1]} mm; ensure vertices are non-collinear and span non-zero width and height.`,
    );
  }
  if (/\bproject:\s*cyclic self-reference\b/i.test(msg)) {
    return geomRefused(
      'Project only from an earlier body or already-placed sibling part (a part cannot project its own unfinished placement).',
      'project',
    );
  }
  const projectMissing = msg.match(/\bproject:\s*(?:unknown body or placed part|face|edge|no cylindrical (?:bore|axis)|no outer cylinder)\s+"([^"]+)"/i);
  if (projectMissing) {
    return {
      kind: 'unknown_reference',
      severity: 'error',
      message: msg,
      ...loc,
      brokenRef: {
        refKind: /\bedge\b/i.test(msg) ? 'edge' : 'face',
        missingRef: projectMissing[1],
        featureKind: 'project',
        candidates: [],
      },
      remediation: {
        action: 'replace_reference',
        hint: 'Reference an existing body or already-placed sibling part (`<partOrBody>.<top|bottom|front|back|left|right|bore|axis|edge_0>`).',
      },
    };
  }
  if (/\bproject:\s*ambiguous part target\b/i.test(msg)) {
    return invalidParam(
      'Qualify the multi-body part reference as `<placedPartId>.<bodyId>.<face|bore|edge|axis>`.',
      'project',
    );
  }
  if (/\b(?:hole lies outside outer profile|hole must lie strictly inside the outer profile|holes overlap|nested holes are not allowed)\b/i.test(msg)) {
    return geomRefused(
      'Reduce hole radius or move cx/cy so every hole lies strictly inside the outer profile without touching or overlapping other holes.',
      'hole',
    );
  }
  if (/\bmirror inside sketch requires\b/i.test(msg)) {
    return invalidParam(
      'Add closed=false to spline (or use an open move/line/arc/bezier chain or open path) before mirror axis=x|y.',
      'closed',
    );
  }

  // #5954: Reverse-direction remediation guards (never emit reduce_50 on radius or pitch).
  if (codes.has('BEND_DOES_NOT_FIT') && /\b(?:reduce length or increase radius|hem return leg)\b/i.test(msg)) {
    return geomRefused(
      'Reduce hem len or increase bend radius r so the return leg clears the plate skin.',
      'len',
    );
  }
  if (codes.has('PERFORATE_PITCH_TOO_SMALL') || /\bpitch\b.*\bmust exceed\b/i.test(msg)) {
    return geomRefused(
      'Increase pitch (or pitch_y) so it exceeds the perforation hole/slot dimensions, or reduce hole/slot_len.',
      'pitch',
    );
  }

  // #5954 / #5953: Retaining-hardware and enclosure kernel refusals previously misclassified as syntax_error.
  if (codes.has('THICKNESS_MISMATCH')) {
    return geomRefused(
      'Match sheet_convert t= to the detected plate thickness on the target face (or omit t= to auto-detect).',
      't',
    );
  }
  if (codes.has('BEAD_KIND')) {
    return geomRefused(
      'Place weld_bead at a member end that meets another member\'s flat face or at a gusset joint.',
    );
  }
  if (codes.has('GLAND_DIMENSIONS')) {
    return geomRefused(
      'Verify oring_gland d= is the groove bottom/reference diameter (Ø mm, same unit as seal=, NOT groove depth) and size w= and ring_id/ring_cs for valid squeeze and fill.',
      'd',
    );
  }
  if (/\bleaves insufficient\b.*\bwall\b/i.test(msg)) {
    return geomRefused(
      'Reduce the bore/rod diameter or increase the outer neck/shank/body dimensions to leave sufficient wall thickness.',
    );
  }
  // #5867: remaining clevis-fork / pillow-block parameter constraint refusals (never syntax_error).
  const mechParam = msg.match(
    /\b(?:clevis-fork|pillow-block)\s+([a-zA-Z_][a-zA-Z0-9_]*)\b.*(?:must be|must exceed|must reach|exceeds|is too tight|requires|leaves insufficient|breaks through)/i,
  );
  if (mechParam) {
    return invalidParam(
      `Adjust ${mechParam[1]} (or related body dimensions) to satisfy the geometric wall/clearance constraint.`,
      mechParam[1],
    );
  }
  if (codes.has('INVALID_INPUT')) {
    if (/\bbody\b.*\blarger than its opening\b/i.test(msg)) {
      return geomRefused(
        'Increase connector_opening w/h or reduce body_w/body_h so the connector body fits inside its opening.',
      );
    }
    return geomRefused('Adjust the statement dimensions or options to satisfy the geometric input constraints.');
  }

  if (codes.has('G2_FILLET_UNSUPPORTED_TOPOLOGY') || /\bG2_FILLET_UNSUPPORTED_TOPOLOGY\b|G2 curvature continuity requires|G2 cross-section (?:strips|continuity)/i.test(msg)) {
    return {
      kind: 'geometry_refused',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter: 'continuity',
        candidates: ['g1'],
        hint: 'Use continuity=g1 (optionally with corner=g2 for smooth 3+ edge corners), or apply continuity=g2 only to non-intersecting straight edges between two planar faces.',
      },
    };
  }
  if (hasAnyBracketCode(codes, FULL_ROUND_CODES)) {
    return geomRefused('Ensure the rounded face is clear above and both opposing side faces drop at least width/2 below it.');
  }
  if (/\bU\/V curves do not intersect within tolerance\b|\bcurves do not intersect within tolerance\b/i.test(msg)) {
    return geomRefused('Align U/V curve endpoints and intersection coordinates so every U curve meets every V curve within tolerance.');
  }
  if (/\bfound\s+\d+\s+(?:(?:equal|ambiguous)\s+)?(?:(?:outer|inner)\s+)?(?:cylindrical|curved)\s+faces on\s+"[^"]+"/i.test(msg)) {
    return invalidParam(
      'Use face=outer for the largest outer cylinder, face=inner for an inner bore, or specify an explicit curved face name.',
      'face',
    );
  }
  if (/\bcould not find an?\s+(?:(?:outer|inner)\s+)?(?:cylindrical|curved)\s+face(?:\s+"[^"]+")?\s+on\s+"[^"]+"/i.test(msg)) {
    return invalidParam(
      'Target a body with a matching cylindrical/curved face, or change face= to outer, inner, curved, or an explicit face name.',
      'face',
    );
  }
  if (/\b(?:knurl\s+)?tooth count must be an integer between\b/i.test(msg)) {
    return invalidParam('Set face_knurl count to an integer between 8 and 180.', 'count');
  }
  if (/\b(?:scale_ticks|emboss|engrave)\s+requires\s+an?\s+external\b/i.test(msg)) {
    return geomRefused('Target a body with an external curved or conical face (outer surface), or adjust face= and axis=.', 'face');
  }
  if (/\bscale_ticks\b.*(?:annular ring width|annular bore)/i.test(msg)) {
    return geomRefused(
      'Widen the annular ring or adjust scale_ticks r= and h= so all ticks stay strictly within [minRadius, maxRadius].',
      /\bh\b/i.test(msg) ? 'h' : 'r',
    );
  }
  if (/\bdraft along [xyz] is not supported on curved revolved side walls\b|\bis not square to the pull direction\b/i.test(msg)) {
    return geomRefused(
      'Draft requires planar or cylindrical faces parallel to the pull axis; encode the taper angle directly into the revolve sketch profile for curved bezier/arc walls.',
      'angle',
    );
  }
  if (codes.has('PATH_NOT_TANGENT') || /\bnot G1 tangent\b/i.test(msg)) {
    return geomRefused('Round sharp path corners with corner_r=<mm> or use tangent arcs so consecutive segments are G1 continuous.', 'corner_r');
  }
  if (codes.has('BEND_DOES_NOT_FIT') && /\barc radius\b.*\btoo tight\b/i.test(msg)) {
    return geomRefused('Increase path corner_r or reduce flange width so corner_r clears the swept flange cross-section.', 'width');
  }
  if (codes.has('NOT_A_SHEET') || /\bcould not find opposing skin face\b/i.test(msg)) {
    return geomRefused('Target a planar sheet skin face with an opposing parallel skin at thickness T (not a thin edge face or non-sheet solid).', 'face');
  }
  if (codes.has('SHEET_BEND_CLEARANCE') || /\bfootprint extends outside the selected sheet face\b/i.test(msg)) {
    return geomRefused('Center the feature on the sheet face (omit at= or adjust at=[u,v]) or reduce feature size to clear edges and bends.', 'at');
  }
  if (hasAnyBracketCode(codes, TAB_SLOT_JOINERY_CODES) || /\b(?:tab_and_slot|finger_joint)\s+failed\b/i.test(msg)) {
    return geomRefused('Verify plate A edge faces plate B mating face with matching overlap, or adjust edge=/face=, offset=, len=, count=, or clearance=.');
  }
  if (/\bthe split plane\b.*\bdoes not cross the target\b/i.test(msg)) {
    return geomRefused(
      'Adjust split at= or reduce gap= so both split planes intersect the target solid.',
      /\bgap\s*=/i.test(loc.statement ?? '') ? 'gap' : 'at',
    );
  }
  if (/\b(?:untrim_surface|unstitch_surface)\s+failed\b/i.test(msg)) {
    return geomRefused('Target a valid surface sheet or face with a trimmed loop, or adjust face=/mode=internal|all.', 'face');
  }
  if (/\b(bends too tightly|path bend radius|minimum bend radius)\b/i.test(msg)) {
    const isFlexPipe =
      /\bflex_pipe\b/i.test(msg)
      || (loc.statement !== undefined && /^\s*flex_pipe\b/i.test(loc.statement));
    return geomRefused(
      isFlexPipe
        ? 'Reduce flex_pipe r=, reduce sag=, or increase length= (or adjust dir_from=/dir_to=) so the curve clears the tube radius.'
        : 'Reduce the profile radius or increase corner_r/bend_r (or lengthen adjacent path segments).',
      isFlexPipe ? 'sag' : undefined,
    );
  }
  if (/\bpipe[_-]flange\b.*\b(?:hubDiameter|bolt holes|outer rim|raisedFaceDiameter|rf_d|neckDiameter|neck_d|bcd|crowd)\b/i.test(msg)) {
    const param = /\b(?:hubDiameter|hub_d)\b/i.test(msg)
      ? 'bcd'
      : /\bouter rim\b/i.test(msg)
        ? 'od'
        : /\b(?:raisedFaceDiameter|rf_d)\b/i.test(msg)
          ? 'rf_d'
          : 'bcd';
    return geomRefused(
      'Increase bcd= (or od=), set a smaller hub_d= (>= bore + 4 mm), or reduce bore=/bolt_d= so hub and bolt holes maintain >= 1 mm clearance.',
      param,
    );
  }
  if (/\bcylindrical_wrap\b.*(?:requires a closed 2D sketch profile|exceeds cylinder circumference|meets or exceeds cylinder circumference|requires an outward cylindrical face|could not find an outward cylindrical face|degenerate dimensions|failed on)/i.test(msg)) {
    return geomRefused(
      /requires a closed 2D sketch profile/i.test(msg)
        ? 'Use a closed 2D sketch profile (rect, circle, slot, ellipse, polygon, or closed loop) for cylindrical_wrap sketch=.'
        : /circumference/i.test(msg)
          ? 'Reduce sketch width or increase wrap radius so width stays below cylinder circumference (2*pi*r).'
          : 'Target a body with an outward cylindrical face or specify explicit r=<mm> and compatible sketch dimensions.',
    );
  }
  if (/\brevolve:\s*the profile touches the axis between its vertices\b/i.test(msg)) {
    return geomRefused(
      'Remove corner_r on axis vertices at r=0 or keep curved profile edges strictly at r >= 0.01 mm from the revolve axis (terminate straight segments cleanly on the axis).',
    );
  }
  if (/\brevolve:\s*the profile crosses the axis\b|\bcross(?:es)? the (?:spin )?axis\b/i.test(msg)) {
    return geomRefused('Keep all profile radial coordinates >= 0 so the sketch does not cross the revolve axis.');
  }
  if (/\brevolve:\s*the profile lies on the axis\b/i.test(msg)) {
    return geomRefused('Move profile geometry away from the revolve axis (r > 0) so the revolved region encloses a non-zero volume.');
  }
  if (/\brevolve:\s*the profile meets the axis at a single vertex\b/i.test(msg)) {
    return geomRefused('Avoid pinching the revolve profile to a single point on the axis; add a flat axial edge along r=0 or offset the vertex strictly to r >= 0.01 mm.');
  }
  if (/\brevolve:\s*the arc direction cannot be determined\b/i.test(msg)) {
    return geomRefused('Adjust the arc segment endpoints or center so the arc direction is unambiguous relative to the revolve axis.');
  }
  if (/\brevolve:\s*a profile needs at least two segments\b/i.test(msg)) {
    return geomRefused('Provide a closed revolve profile with at least two segments (or a single full-circle arc).');
  }
  if (/\brevolve:\s*(?:the angle must be|startAngle must be|the axis needs a direction)\b/i.test(msg)) {
    const param = /\bstartAngle\b/i.test(msg) ? 'startAngle' : /\baxis\b/i.test(msg) ? 'axis' : 'angle';
    return invalidParam('Use angle in (0, 360] deg, startAngle in (-360, 360) deg, and a non-zero revolve axis direction.', param);
  }
  if (/\btopology:\s*body\b.*\bfails Euler[–-]Poincar[ée](?![a-z])/i.test(msg)) {
    return geomRefused(
      'Solid failed Euler–Poincaré manifold topology validation (likely a non-manifold junction, disconnected shell, or hollow/filleted profile pinching or touching axis r=0). Check profile axis clearance, remove corner_r on axis vertices, or split complex booleans/hollow profiles into separate solid operations.',
    );
  }
  if (/\btopology:\s*shell\b.*\bis not connected\b/i.test(msg)) {
    return geomRefused(
      'Solid shell is disconnected (multiple components). Split disconnected geometry into separate bodies, or model hollow interiors by revolving/extruding the outer solid and subtracting an inner cavity instead of splitting the shell.',
    );
  }
  if (/\btopology:\s*(?:vertex\b.*\b(?:is not manifold|does not partition into closed face discs)|edge\b.*\b(?:has\s+(?:unbalanced\s+)?\d+\s+uses|is unused)|coedge\b.*\bnot opposite uses|face\b.*\bneeds exactly one outer loop|loop\b.*\b(?:is empty|next\/prev|does not end where)|B-rep has no faces|lineage:)/i.test(msg)) {
    return geomRefused(
      'Kernel B-Rep topology check failed (non-manifold edge/vertex, open boundary, or empty/degenerate solid). Eliminate zero-thickness tangencies, overlapping coplanar cuts, or axis-pinched revolve profiles, and rebuild with clean solid primitives/booleans.',
    );
  }
  if (/\bOffset face:\s*the parent must be\b/i.test(msg)) {
    return geomRefused('Apply offset_face to a supported solid parent (box, drafted extrusion, straight polygon extrusion, through-hole plate, split/shell/boolean derived solid, or a previous offset_face).');
  }
  const missingOffsetSurfFace = msg.match(/\boffset surface:\s*face\s+"([^"]+)"\s+does not exist on source body\b/i);
  if (missingOffsetSurfFace) {
    return {
      kind: 'unknown_reference',
      severity: 'error',
      message: msg,
      ...loc,
      brokenRef: { refKind: 'face', missingRef: missingOffsetSurfFace[1], featureKind: 'offset_surface', candidates: [] },
      remediation: { action: 'replace_reference', hint: 'Select an existing native face name on the source surface body (or omit face=/faces= to offset all faces).' },
    };
  }
  if (/\bpath\s+[^:]+:\s*segment adjacent to vertex\s+\d+\s+is too short\b/i.test(msg)) {
    return geomRefused('Reduce bend_r/corner_r or lengthen the adjacent path segments so the bend fits without self-intersection.', 'bend_r');
  }
  if (/\bhollow_fill\b/i.test(msg)) {
    return geomRefused('Adjust hollow_fill tank geometry, wall/clearance inset, corner_r, or fill_ratio so a valid fluid cavity remains inside the tank.');
  }
  if (/\barc\s+r\s*\([^)]*\)\s*must be\s*>=/i.test(msg)) {
    return geomRefused('Increase arc radius r to at least half the chord length between start and end points.', 'r');
  }
  if (/\barc\s+(?:via=\s*(?:points are collinear|requires three distinct|circumcenter overflowed)|requires distinct start and end points|requires either r=|specify either r=)|\b(?:bezier segment is degenerate|line segment length must be|close requires at least one segment)\b/i.test(msg)) {
    return geomRefused('Adjust curve chain coordinates or arc parameters (distinct endpoints, non-collinear via= point, non-degenerate segment).');
  }
  if (/\bExtruded profile:\s*(?:The loop (?:crosses|touches or overlaps) itself|A loop needs 1\.\.64 segments)\b/i.test(msg)) {
    return geomRefused(/(?:crosses|touches or overlaps) itself/i.test(msg)
      ? 'Reorder or adjust sketch curve control points so the closed loop does not self-intersect or touch itself.'
      : 'Simplify the sketch loop to between 1 and 64 analytic curve segments.');
  }
  if (/\b(?:extrude requires a closed sketch loop|Cannot (?:extrude|revolve|loft) open path sketch)\b/i.test(msg)) {
    return geomRefused(
      /\buse polygon \[\[\.\.\.\]\]/i.test(msg)
        ? 'Use polygon [[...]] (or repeat the first point at the end of path [[...]]) to close the loop for extrude/revolve/loft, or use thin_extrude / sweep / surface_revolve for open paths.'
        : 'Add close at the end of the sketch curve chain for extrude/revolve/loft, or use thin_extrude / sweep / surface_revolve for open paths.',
    );
  }
  if (/\ba section with curves other than lines and arcs\b/i.test(msg)) {
    return geomRefused('Shell this curved revolved profile with an open face (e.g. open=top) or replace non-circular curves with tangent lines/arcs.');
  }
  if (/\bcannot combine smooth=true with\b/i.test(msg)) {
    return invalidParam('Remove smooth=true when using an analytic open curve chain, corner_r, or bend_r path.', 'smooth');
  }
  if (/\bsweep\s+path\s+self-intersects\b/i.test(msg)) {
    return geomRefused(
      'Sweep path crosses itself. For an open rail spline, set closed=false on the spline (or split/reshape the rail so it does not cross itself).',
      'path',
    );
  }
  if (codes.has('OPEN_SWEEP_RAIL') && /tangent kink/i.test(msg)) {
    return geomRefused('The sweep rail has a non-tangent join, which is unsupported with twist=/scale=. Adjust the arc via= point (or bezier handle) so tangents match at the join, set smooth=true on a polyline path, or remove twist=/scale=.');
  }
  if (hasAnyBracketCode(codes, SWEEP_REFUSAL_CODES)) {
    return geomRefused('Ensure the sweep rail is C1-continuous with bend radius greater than the scaled profile radius, or adjust arc/bezier control points, scale=, or twist=.');
  }
  if (/\b(?:sweep|bellows|curve_feature_pattern)\s+path\s+"[^"]+"\s+must be\b/i.test(msg)) {
    return invalidParam('Provide an open path sketch (path [...], spline [...] closed=false, or open move/line/arc/bezier chain).', 'path');
  }
  if (/\bsegment \d+ must be a line or an arc with direction\b/i.test(msg)) {
    return invalidParam('Ensure each open loop segment is a valid line, arc (with direction ccw/cw), or cubic/quadratic nurbs curve.');
  }
  if (codes.has('OFF_SURFACE') || /\bsplit_face\s+(?:failed|curve projection failed)\b|\bface split:/i.test(msg)) {
    return geomRefused('Ensure the split curve and projection direction intersect the target face cleanly and span across its boundaries.');
  }
  if (/\bsegment\s+\d+\s+must be a line, an arc/i.test(msg)) {
    return geomRefused('Use valid line, arc (ccw/cw), or spline/nurbs segments in the sketch (or use path corner_r= / network_surface).');
  }
  if (/\bPath cut pattern:|(?:curve_feature_pattern|curve_body_pattern|rail_revolve|surface_revolve|surface_sweep)\s+failed\b/i.test(msg)) {
    return geomRefused('Check that the open curve/profile is continuous, non-degenerate, and long enough for the requested spacing, count, or sweep.');
  }
  if (/\bloft\b.*(?:must share the same (?:plane|orientation)|distinct offsets along the loft axis|require parallel section planes|sections with holes|cross or fold|folds back|coincident centroids|coplanar with zero separation|closed=true requires at least 3)/i.test(msg)) {
    return geomRefused('Place loft sections on separated non-crossing planes in progressive order along the loft path (or align planes when using guides/holes).');
  }
  if (codes.has('UNSUPPORTED_PROFILE_SHIFT')) {
    const mShift = msg.match(/\bx\s*=\s*([+-]?\d+(?:\.\d+)?)/i);
    const sv = mShift ? Number(mShift[1]) : undefined;
    return geomRefused(sv !== undefined ? `Set profile_shift=${sv} (or higher) so the ring tip circle clears the base circle.` : 'Increase profile_shift so the gear tip circle clears the base circle.', 'profile_shift', Number.isFinite(sv) ? sv : undefined);
  }
  if (codes.has('RIM_INTERSECTION')) {
    const mRim = msg.match(/at least\s*Ø\s*(\d+(?:\.\d+)?)/i);
    const sv = mRim ? Number(mRim[1]) : undefined;
    return geomRefused(sv !== undefined ? `Increase rim (outer diameter, not wall thickness) to at least ${sv} mm (or use rim_t=<wall>).` : 'Increase rim (outer diameter >= root_d + 4 mm, or use rim_t=<wall>).', 'rim', Number.isFinite(sv) ? sv : undefined);
  }
  if (/\b(?:emboss|engrave)\s+color\/material requires mode=decal\b/i.test(msg)) {
    return { kind: 'invalid_params', severity: 'error', message: msg, ...loc, remediation: { action: 'adjust_value', parameter: 'mode', suggestedParameter: 'decal', candidates: ['decal'], hint: 'Add mode=decal when specifying color= or material= on emboss/engrave.' } };
  }
  if (codes.has('KEY_FIT') || /\bkeyway target "[^"]+" has (?:no cylindrical|\d+ bores)\b/i.test(msg)) {
    return geomRefused('Target a body with a valid cylindrical bore or external shaft face, and ensure keyway w= and depth= stay within the wall/chord limits.', 'depth');
  }
  if (/\bhandwheel\s+\w+\s+(?:must|leaves less than)\b/i.test(msg)) {
    return invalidParam('Adjust handwheel dimensions (od, rim_d, spoke_w, spoke_t, hub_d, hub_h, bore, handle_h) so all proportions fit.');
  }
  if (/\bcould not determine local wall thickness\b.*\bspecify an explicit cut depth\b/i.test(msg)) {
    return geomRefused('Specify an explicit depth=<mm> option because local wall thickness could not be probed automatically.', 'depth');
  }
  if (/\b(?:fillet|chamfer)\s+edges=(?:near|pair|between|pocket_rim|horizontal)\b|\b(?:fillet|chamfer)\s+edges=[^\s]+\s+evaluated to 0 edges\b|\bInvalid\s+(?:edges\s+(?:selector|list|filter)|edge-set\s+expression)\b|\bUnknown\s+edge-set\s+binding\b|\bedges=(?:near|pair|between|pocket_rim|horizontal)\([^)]*\)\s+requires\b|\bedges\(\.\.\.\)\s+requires\b/i.test(msg)) {
    const cands = [...msg.matchAll(/\d+\)\s+([^\s]+)\s+start=/g)].map((m) => m[1]);
    return {
      kind: 'invalid_params',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter: 'edges',
        ...(cands.length > 0 ? { candidates: cands } : {}),
        hint: cands.length > 0
          ? `Adjust edges= coordinates or selector using one of the nearest candidate edge midpoints reported above (${cands.join(', ')}).`
          : 'Adjust the edges= selector (near([x,y,z]), pair(a,b), between(f1,f2), pocket_rim(id), horizontal([target]), or a semantic filter).',
      },
    };
  }
  if (/\bchamfer\s+(?:cannot combine|asymmetric 2-distance requires|angle must be|along="[^"]*"\s+is not adjacent|along=\s+requires)\b/i.test(msg)) {
    const param = /\balong\b/i.test(msg) ? 'along' : /\bangle\b/i.test(msg) ? 'angle' : /\bd[12]\b/i.test(msg) ? 'd1' : 'd';
    return invalidParam(
      'Use d=<mm>, d=<mm> angle=<deg> (0 < angle < 90), d=<mm> d2=<mm>, or d1=<mm> d2=<mm>, and ensure along=<face> touches the selected edges.',
      param,
    );
  }
  if (/\bframe_splice\s+failed:.*\b(?:bolt array exceeds plate length|bolt rows exceed plate width)\b/i.test(msg)) {
    return invalidParam(
      'Increase frame_splice len=/w= or reduce bolts_per_side=/rows=/pitch=/seam_span=/row_gauge=/bolt_d= so the bolt pattern fits inside the splice plate.',
      /width/i.test(msg) ? 'w' : 'len',
    );
  }
  if (/\bframe_splice\s+could not find a planar\b/i.test(msg)) {
    return geomRefused(
      'frame_splice requires a planar face (e.g. square/rectangular tube or box); circular tubes have no planar side face — use frame_clamp for round tubes or switch to a square/rectangular member.',
      'face',
    );
  }
  if (/\bframe_splice\s+failed:/i.test(msg)) {
    return geomRefused('Adjust frame_splice dimensions (len, w, t, bolt_d, bolts_per_side, rows, pitch, seam_span) or target planar face.');
  }
  if (/\bframe-corner-bracket\b.*\bboltDiameter\b|\bexceeds clear pocket width\b/i.test(msg)) {
    return geomRefused('Reduce bolt_d, widen the bracket w=, or switch style=center|none so the bolt fits between gussets.', 'bolt_d');
  }
  if (hasAnyBracketCode(codes, DOGBONE_CORNER_CODES) || /\bdogbone\s+(?:requires|failed)\b/i.test(msg)) {
    return geomRefused('Target concave 90-degree interior pocket edges/faces or reduce bit_d so the dogbone relief fits.', 'bit_d');
  }
  if (hasUpperCode && !hasStructuredLimit && ![...codes].some(isReduce50KernelCode)) {
    return geomRefused('Adjust geometric parameters or target faces/edges to satisfy the kernel constraint reported above.');
  }
  return null;
}
