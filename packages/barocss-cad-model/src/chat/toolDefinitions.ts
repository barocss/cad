// The chat tools' definitions (R3, moved verbatim from chat/tools.ts): which tools a batch may hold and which change
// the part, the v1 tools' descriptions and input schemas, describe, the argument check, the tools list and the system
// prompt — in their order, so what a model reads is the same to the byte.
import { commandById } from '../app/commands';
import type { ToolDefinition } from './api';
import { CAGE_MUTATORS, CAGE_TOOLS } from './cageTools';
import { DRAWING_CHANGES, DRAWING_TOOLS } from './drawing';
import { OUTPUT_TOOLS } from './outputDefinitions';
import { ROW_KINDS } from '../engine/rowDefinitions';
import { GROUPS, V2_OF } from './groups';
import { ROBOT_TOOLS } from './robot';
import { BRIEF_TOOLS } from './brief';
import { QUESTION_TOOLS } from './questions';
import { DRAFT_TOOLS } from './drafts';
import { STANDARDS_TOOLS } from '../standards/provenance';
import { REFERENCE_TOOLS } from './references';
import { ASSEMBLY_TOOLS } from './assembly';
import { CHAT_COMMANDS, COMMAND_DOCS } from './part/features';
import { DIRECT_RULED_COMMAND } from './directRuledProposal';
import { DIRECT_GUIDED_FILL_COMMAND } from './directGuidedFillProposal';
import { DIRECT_THICKEN_COMMAND } from './directThickenProposal';
import { photoPairTool, proposePhotoPairTool } from './photoPairTool';

const directCommands = [DIRECT_RULED_COMMAND, DIRECT_THICKEN_COMMAND, DIRECT_GUIDED_FILL_COMMAND];
export const FEATURE_COMMANDS = [...CHAT_COMMANDS, ...directCommands.map(command => command.command)];

/** The tools a batch may hold (those changing the base part, one at a time). */
// (The drawing tools that change it ride in ops: an agent proposes a drawing change, R14.5.)
export const BATCHABLE = new Set(['add_assembly_step', ...DRAWING_CHANGES, 'load_rows', 'set_parameters', 'set_joints', 'set_frames', 'set_waypoint', 'lock_part', 'pattern_part', 'edit_pattern', 'delete_pattern', 'cut_parts', 'set_inputs', 'set_variants', 'set_brief', 'set_material', 'set_stock', 'set_casting', 'set_frame_stock', 'set_frame_sections', 'set_welds', 'import_drawing', 'add_keepout', 'add_datum', 'set_requirements', 'run_script', 'run_command', 'add_features', 'edit_feature', 'delete_feature', 'promote_entity', 'inverse_edit', 'delete_face_heal', 'add_part', 'place_part', 'delete_part', 'add_mate', 'edit_mate', 'delete_mate', 'insert_part', 'snap_part', 'add_library_part', ...CAGE_MUTATORS]);
/** The tools a batch (apply_ops, a patch) may hold (A7.5: a candidate's unsupported op is refused by name before it runs). */
export const BATCHABLE_TOOLS: ReadonlySet<string> = BATCHABLE;
export const MUTATORS = new Set(['load_rows', 'set_stock', 'set_frame_stock', 'set_parameters', 'set_frame_sections', 'apply_ops', 'run_script', 'restore', 'set_requirements', 'import_drawing', 'restore_best', 'run_command', 'add_features', 'edit_feature', 'delete_feature', 'promote_entity', 'inverse_edit', 'delete_face_heal', 'extrude_image_layer', 'inflate_image_layer', 'add_library_part', ...CAGE_MUTATORS]);

export const isMutator = (name: string) => MUTATORS.has(name);

const nameList = { type: 'array', items: { type: 'string' } };
const cornerSidePair = { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 2, maxItems: 2, uniqueItems: true };
const sketchCornerInput = (field: 'distance' | 'radius', operation: string) => {
  const chamfer = field === 'distance';
  const selector = chamfer ? 'bevel' : 'fillet';
  const group = selector + 's';
  const name = chamfer ? 'Chamfer' : 'Fillet';
  const results = chamfer ? 'sketchChamfers' : 'sketchFillets';
  const groupDescription = chamfer ? 'Distinct saved Chamfer side IDs. Different starting setbacks can share one new setback.'
    : 'Distinct saved Fillet side IDs. Different starting radii can share one new radius.';
  const twoDistanceDescription = chamfer ? ' For one bevel from sketchTwoDistanceChamfers, send both distances. To add Chamfers at two original perpendicular corners, send those side pairs as corners. In both cases distance is incoming and outgoingDistance is outgoing.' : '';
  return {
    type: 'object',
    description: `${operation} in sketch mm. Send it alone with index and expectedRevision. Use the sketch ID and side pairs from query.edit_fields with includeSketchCorners. To resize a saved ${name}, use its side ID from ${results} as the ${selector} selector. To resize two or more saved ${name}s together, send their side IDs as ${group}. ${groupDescription}${twoDistanceDescription}`,
    additionalProperties: false,
    required: ['sketch', field],
    oneOf: [{ required: ['sides'] }, { required: ['corners'] }, { required: [selector] }, { required: [group] }],
    properties: {
      sketch: { type: 'string', minLength: 1 },
      sides: { ...cornerSidePair, description: 'One pair of incident straight side IDs.' },
      corners: { type: 'array', minItems: 2, items: cornerSidePair, description: 'Two or more distinct corner pairs. One operation uses the same size for every pair.' },
      [selector]: { type: 'string', minLength: 1, description: `The side ID of one saved constrained ${name} to resize.` },
      [group]: { type: 'array', minItems: 2, uniqueItems: true, items: { type: 'string', minLength: 1 },
        description: groupDescription },
      [field]: { type: 'number', exclusiveMinimum: 0 },
      ...(chamfer ? { outgoingDistance: { type: 'number', exclusiveMinimum: 0,
        description: 'Outgoing setback in sketch mm for one saved bevel or two original perpendicular corners. Omit for other selections.' } } : {}),
    },
  };
};
/** A face or edge: its name, or a selector (A1.2) that resolves to it (the result reports the name). */
const SELECTOR = 'or a selector: a feature\'s face by role {"feature": index or id, "role": "top" | "bottom" | "side2" (by position) or "side[e3]" (a sketch drawn in the sketcher: by its edge\'s id) | "side" (one of its sides) | "cut" …}, the flat face facing a direction {"normal": [0, 0, 1], "pick": "max" | "min"}, either with "on": a body key and "all": true for every face that fits; an edge {"between": [face, face]}';
const selectorList = (what: string) => ({ type: 'array', items: { anyOf: [{ type: 'string' }, { type: 'object' }] }, description: `${what}: names, ${SELECTOR}.` });
const oneSelector = (what: string) => ({ anyOf: [{ type: 'string' }, { type: 'object' }], description: `${what}: a name, ${SELECTOR}.` });
const commandDoc = CHAT_COMMANDS.map(id => {
  const c = commandById(id)!, d = COMMAND_DOCS[id];
  const values = Object.entries(d.values).map(([k, v]) => `${k}: ${v}`).join('; ');
  return `- ${id} (${c.label}) — select ${d.selection}${values ? `; values: ${values}` : ''}`;
}).concat(directCommands.map(command => `- ${command.command} (${command.label}) — ${command.hint} ${command.selection} See describe for values.`)).join('\n');

/**
 * `describe` (A5.3): what the consolidated list leaves out, on request — a tool's actions, an action's full v1
 * description and schema, a command's selection and values, a feature kind's node JSON.
 */
export function describe(args: Record<string, unknown>): Record<string, unknown> | { error: string } {
  if (typeof args.command === 'string') {
    const command = args.command.replace(/_/g, '-');
    const direct = directCommands.find(entry => entry.command === command);
    if (direct) return direct;
    const c = commandById(command), d = c && COMMAND_DOCS[c.id];
    if (!c || !d || !CHAT_COMMANDS.includes(c.id)) return { error: `No command "${args.command}"; commands: ${FEATURE_COMMANDS.join(', ')}.` };
    return { command: c.id, label: c.label, hint: c.hint, selection: d.selection, values: d.values };
  }
  if (typeof args.feature === 'string') {
    const add = TOOLS.find(t => t.name === 'add_features')!, lines = add.description.split('\n').filter(l => l.includes(`"kind":"${args.feature}"`));
    if (!lines.length) return { error: `No feature kind "${args.feature}"; kinds: ${featureKinds().join(', ')}.` };
    return { feature: args.feature, nodes: lines.map(l => l.replace(/^- /, '')), note: 'Dimensions in mm; Dim = a number or {"parameter": name}; i = a node index.' };
  }
  const tool = typeof args.tool === 'string' ? args.tool : undefined, g = tool ? GROUPS[tool] : undefined;
  if (tool && (!g || tool === 'describe')) return { error: `No tool "${tool}"; tools: ${Object.keys(GROUPS).filter(n => n !== 'describe').join(', ')}.` };
  if (!g) return { tools: Object.fromEntries(Object.entries(GROUPS).filter(([n]) => n !== 'describe').map(([n, x]) => [n, Object.keys(x.actions)])) };
  const action = typeof args.action === 'string' ? args.action : undefined;
  if (action === undefined) return { tool, actions: Object.fromEntries(Object.entries(g.actions).map(([a, [, hint]]) => [a, hint])) };
  const v1 = g.actions[action]?.[0], t = v1 && TOOLS.find(x => x.name === v1);
  if (!t) return { error: `${tool} has no action "${action}"; actions: ${Object.keys(g.actions).join(', ')}.` };
  return { tool, action, description: t.description, input: t.input_schema };
}
/** The feature kinds add_features documents. */
function featureKinds(): string[] {
  const add = TOOLS.find(t => t.name === 'add_features')!;
  return [...new Set([...add.description.matchAll(/"kind":"([a-z-]+)"/g)].map(m => m[1]).filter(k => k !== 'line' && k !== 'arc'))];
}
export { featureKinds };

const PART_TOOLS: ToolDefinition[] = [
  {
    name: 'get_part_summary',
    description: 'Read feature nodes, sketch and Direct IDs, parameters, body volume and bounds, and persistent names. Supply body and page for large parts. Read before using unknown geometry. For a supported held Fillet or Chamfer, held_finish_recovery lists the revision, authored edges, tentative matches and eligible Studio History picks. For a paired Fillet beside a separate box, independent_body identifies the box that stays unchanged.',
    input_schema: { type: 'object', properties: { body: { type: 'string', description: 'A body key (e.g. "b27") to list the faces and edges of.' }, page: { type: 'integer', description: 'The page of that body\'s faces and edges (60 a page, from 1).' } }, additionalProperties: false },
  },
  {
    name: 'list_feature_edit_fields',
    description: 'Read the current fields of one feature by index from get_part_summary. Returns field keys, values, units or options, and the current part revision. Use the key in edit_feature values and pass the revision as expectedRevision. A null numeric value is unavailable. A named parameter is the current binding. With includeSketchCorners, sketchCorners lists straight incident side pairs and points in sketch mm. When present, sketchChamfers lists saved bevel IDs and equal setbacks, sketchTwoDistanceChamfers lists saved bevel IDs and both setbacks, and sketchFillets lists saved Fillet IDs and radii. The sizes are in mm. Edits and proposals still validate the value and geometry.',
    input_schema: { type: 'object', properties: { index: { type: 'integer', minimum: 0 }, includeSketchCorners: { type: 'boolean' } }, required: ['index'], additionalProperties: false },
  },
  {
    name: 'run_command',
    description: `Runs one studio command, exactly as the toolbar and its HUD would: the same availability rules, value ranges and defaults (omitted values take the HUD default). Faces, edges and bodies are selected by name; the command applies to that selection. Commands:\n${commandDoc}\nText relief uses one exact individual +Z top face of a supported upright solid, raw scalar text and prepared FontSource JSON; x/y place its world-XY baseline, depth is positive, and mode is emboss or engrave. No fallback font, shaping or curved-face wrapping is provided. The result has the bodies after evaluation (volume, bounds, face and edge names) or the refusal reason; nothing changes on a refusal.`,
    input_schema: {
      type: 'object',
      properties: {
        command: { type: 'string', enum: FEATURE_COMMANDS },
        values: { type: 'object', description: 'Command values by key (numbers in mm or degrees; choices as strings; text is the original scalar string and font is prepared FontSource JSON for text commands).', additionalProperties: { type: ['number', 'string'] } },
        faces: selectorList('Faces to select'),
        edges: selectorList('Edges to select'),
        bodies: { ...nameList, description: 'Body keys to select (e.g. "b1").' },
        sketches: { type: 'array', items: { type: 'integer', minimum: 0 }, description: 'Optional 0-based sketch node indices to select (e.g. for explode-text).' },
        point: { type: 'array', items: { type: 'number' }, description: 'Optional picked point [x, y, z] on the face (hole default centre).' },
        expectedRevision: { type: 'string', description: 'Revision from query.render or query.rebuild in the same part scope. For direct-ruled, direct-thicken and direct-guided-fill, use direct_revision from query.summary. Refuses before selecting any geometry if the part has changed.' },
      },
      required: ['command'], additionalProperties: false,
    },
  },
  {
    name: 'add_features',
    description: `Appends raw feature nodes for what no command covers: sketched profiles and the solids made from them (polygon or line/arc outlines, sketches on other planes, extrudes with draft or a start Z, revolves, sweeps, lofts), blind holes, or feature-level control. Nodes are checked, appended in order (each new node gets the next index) and evaluated together; on any error nothing is added. Node kinds (dimensions in mm; Dim = number or {"parameter": name}):
- {"kind":"sketch","profile":"rectangle","min":[x,y],"max":[x,y]} | {"kind":"sketch","profile":"circle","center":[x,y],"radius":r} | {"kind":"sketch","profile":"polygon","points":[[x,y],...]} | {"kind":"sketch","profile":"loop","segments":[{"kind":"line","start":[x,y]} | {"kind":"arc","start":[x,y],"center":[x,y],"direction":"ccw"|"cw"} | {"kind":"nurbs","start":[x,y],"degree":3,"knots":[...],"controlPoints":[[x,y],...],"weights":[...]}, ...]} | {"kind":"sketch","profile":"equation-curve","mode":"parametric"|"explicit","xExpr"?:string,"yExpr":string,"tMin"?:Dim,"tMax"?:Dim,"xMin"?:Dim,"xMax"?:Dim,"rangeUnit"?:"mm"|"cm"|"m"|"in"|"ft"|"deg"|"rad","samples"?:number,"close"?:"none"|"chord"|"x-axis"|"y-axis"} | {"kind":"sketch","profile":"text","texts":[{"text":str,"font":{"blob":hash,"filename":name},"size":Dim,"at":[Dim,Dim],"angle"?:deg,"tracking"?:Dim,"tolerance":number}]}; optional "plane":{origin,normal,xAxis} (default XY at Z 0), "regions" (more loops), "holes" (loops cut out; straight extrudes only), "texts" (mixed with loops, convertible via run_command "explode-text")
- {"kind":"sketch","profile":"rectangle","min":[x0,y0],"max":[x1,y1],"outline":{"points":[[x0,y0],[x1,y0],[x1,y1],[x0,y1]],"lengths":{"0":width,"1":depth},"hv":{"h":[0,2],"v":[1,3]}}} (one straight rectangle on default XY; finite numeric bounds and matching two driving lengths in mm; optional "sideTags":{"outer":[four distinct side IDs]})
- {"kind":"cylindrical-wrap","parent":Ref,"faces":[one exact original +Y cylinder wall name],"rectangle":{"u":[u0,u1],"v":[v0,v1]},"height":Dim} — one rectangle in the first native quarter: 0<u0<u1<0.5, 0<v0<v1<1. Positive height within the modeling range. Original upright native cylinder (any XY center), no holes, text, or engraving. Downstream features (transforms, booleans, holes, fillets, export) are supported. Stored individual face signatures are required. Mass reports the certified closed reference, not literal stored coefficient closure.
- {"kind":"band-surface","version":1,"a":{"parent":Ref,"edges":[exact kernel edge names]},"b":{"parent":Ref,"edges":[…]},"flip"?:true} — an exact ruled sheet between two edge chains (each one simple open chain or one closed loop, both open or both closed, up to 32 names per side, a name on one side only) of two visible bodies, which stay bodies. Names are strict: a lost or moved edge refuses the band, it never retargets. No thickness yet (waits on exact thicken #2258).
- {"kind":"blend-surface","version":1,"a":{"parent":Ref,"edges":[exact kernel edge names]},"b":{"parent":Ref,"edges":[…]},"continuity"?:"g0"|"g1"|"g2","bulge1"?:number,"bulge2"?:number,"flipA"?:true,"flipB"?:true,"reverse"?:true} — smooth G0/G1 (tangent)/G2 (curvature) NURBS bridge surface between two open or closed edge chains matching adjacent face tangents and normal curvature.
- {"kind":"network-surface","version":1,"uCurves"?:[Curve,...],"vCurves"?:[Curve,...],"uSides"?:[{"parent":Ref,"edges":[…]}],"vSides"?:[{"parent":Ref,"edges":[…]}],"width"?:Dim,"depth"?:Dim,"uCrown"?:Dim,"vCrown"?:Dim,"centerHeight"?:Dim,"twist"?:deg,"mode"?:"smooth"|"ruled","flip"?:bool} — Gordon transfinite interpolation NURBS surface S(u,v)=S_u+S_v-S_uv across intersecting U/V curves or parametric dome/saddle/twist controls.
- Freeform surfaces (#1194): {"kind":"surface-patch","version":1,"sides"?:[{"parent":Ref,"edges":[…],"face"?:name}],"curves"?:[Curve,...],"continuity"?:"C0"|"G1","bulge"?:number} | {"kind":"surface-extrude","version":1,"sketch":idx,"distance":Dim,"direction"?:"one"|"symmetric"|"two","distance2"?:Dim,"draftAngle"?:deg,"flip"?:bool} | {"kind":"surface-revolve","version":1,"sketch":idx,"axis"?:{"origin":[x,y],"direction":"x"|"y"|[dx,dy]},"angle"?:deg,"direction"?:"one"|"symmetric"|"two","angle2"?:deg,"flip"?:bool} | {"kind":"surface-loft","version":1,"sections":[idx,...],"smooth"?:bool,"closed"?:bool} | {"kind":"surface-sweep","version":1,"profile":idx,"path":idx,"orientation"?:"perpendicular"|"parallel","twistAngle"?:deg,"endScale"?:ratio} | {"kind":"offset-surface","version":1,"parent":Ref,"faces":[…],"distance":Dim,"flip"?:bool} | {"kind":"ruled-surface","version":1,"parent"?:Ref,"edges"?:[…],"referenceFace"?:name,"curves"?:[Curve,...],"directionMode"?:"normal"|"tangent"|"direction","length":Dim,"draftAngle"?:deg,"direction"?:[x,y,z],"flip"?:bool,"cornerMode"?:"miter"|"split"} | {"kind":"trim-surface","version":1,"parent":Ref,"tool":{"kind":"plane","origin","normal"}|{"kind":"body","target":Ref}|{"kind":"curves","curves":[…]},"keep"?:"positive"|"negative"|"inside"|"outside"|"both"|{"point":[x,y,z]}} | {"kind":"extend-surface","version":1,"parent":Ref,"edges"?:[…],"side"?:"u-min"|"u-max"|"v-min"|"v-max","distance":Dim,"mode"?:"linear"|"natural"} | {"kind":"cap-surface","version":1,"parent":Ref,"mode"?:"solid"|"sheet"} | {"kind":"reverse-surface","version":1,"parent":Ref} | {"kind":"unstitch-surface","version":1,"parent":Ref,"faces"?:[…]} | {"kind":"untrim-surface","version":1,"parent":Ref,"faces"?:[…],"mode"?:"internal"|"all"} | {"kind":"boundary-fill","version":1,"tools":[{"kind":"body","target":Ref}|{"kind":"plane","origin","normal"},...],"select"?:"largest"|"all"|"outer-added"|{"indices":[…]}|{"seedPoints":[[x,y,z],...]},"consume"?:bool}
- {"kind":"text-relief","parent":Ref,"faces":[one exact individual face name],"text":original string,"font":{"blob":loaded original TTF hash,"filename":original filename,"source"?:supplied string,"license"?:supplied string},"size":Dim,"at":[Dim,Dim],"depth":Dim,"mode":"emboss"|"engrave","tolerance":number,"tracking"?:Dim} — modifies one supported upright closed solid on its flat +Z top. at is the world-XY baseline; size is em height. Positive depth, explicit chord tolerance and stored face signatures are required; no plane, fallback font, shaping or wrap. Component footprints must stay inside the selected face; unsupported native profiles/targets are refused.
- {"kind":"profile-relief","parent":Ref,"faces":[one exact individual +Z face name],"sketches":[i,...],"depth":Dim,"mode":"emboss"|"engrave","clearance"?:number} — embosses or engraves 1..64 disjoint line-only closed component sketches onto one line-only upright slab top cap.
- {"kind":"weld-bead","frame":i,"on":{"member":k,"end":"start"|"end"}|{"gusset":i}|{"cap":i},"leg":Dim,"inner"?:bool} — fillet weld bead body on a frame member square end, gusset seams, or end cap seam.
- {"kind":"surface-emboss","parent":Ref,"faces":[face names; may be empty in wrap mode],"sketch"?:i,"sketches"?:[i,...],"text"?:{"text":original string,"font":{"blob":TTF hash,"filename":name},"size":Dim,"at"?:[Dim,Dim],"tolerance":number,"tracking"?:Dim,"plane"?:{origin,normal,xAxis}},"mode":"emboss"|"deboss"|"split-face","depth"?:Dim,"projection"?:"along-direction"|"closest-point"|"wrap","direction"?:[dx,dy,dz],"tolerance"?:number,"tangentChain"?:bool,"offsetX"?:num,"offsetY"?:num,"rotationDeg"?:num,"name"?:string} — conformally embosses, debosses, or splits curved analytic (cylinder, cone, sphere, torus) and freeform (NURBS, loft, SubD) faces along a projection ray or surface normal to yield strict closed B-rep solids.
- {"kind":"cell-grid","parent":Ref,"face":faceName,"mode":"raised"|"cut","cellShape":"diamond"|"hex"|"square"|"circle"|"sketch","cellSketch"?:i,"pitch"?:Dim,"pitchX"?:Dim,"pitchY"?:Dim,"cellSize"?:Dim,"wallWidth"?:Dim,"ribWidth"?:Dim,"web"?:Dim,"stagger"?:number,"cellAngle"?:deg,"flip"?:bool,"cellOrigin"?:[Dim,Dim],"clip"?:"whole"|"free","minClippedAreaRatio"?:number,"depth"?:Dim,"through"?:bool,"draft"?:deg,"margin"?:Dim,"angle"?:deg,"sketch"?:i,"boundary"?:"rectangle"|"circle","center"?:[Dim,Dim],"width"?:Dim,"height"?:Dim,"maxCells"?:number} — creates a raised knurl/grip pad or blind/through cut cell grid (built-in or custom sketch cell with row stagger, alternating mirror flip, exact minimum web check, and whole/free boundary clipping, up to 1,000 cells) on a planar, cylindrical, or smooth curved face.
- {"kind":"extrude","sketch":i,"height":h,"from"?:z,"draft"?:deg,"thin"?:{"wallThickness":t,"wallSide"?:"one-side"|"other-side"|"symmetric","endCap"?:"miter"|"round"|"square"}}
- {"kind":"thin-extrude","sketch"?:i,"curves"?:[...],"path"?:[[x,y],...],"wallThickness":t,"wallSide"?:"one-side"|"other-side"|"symmetric","endCap"?:"miter"|"round"|"square","extent"?:"blind"|"symmetric"|"two-sided"|"to-object","height"?:h,"height2"?:h2,"from"?:z0,"draft"?:deg,"draft2"?:deg,"op"?:"new"|"join"|"cut"|"intersect","target"?:Ref} (open polyline/arc/spline/curve or closed outer loop)
- {"kind":"revolve","sketch":i,"axis":"x"|"y","origin"?:[a,b],"angleDegrees":deg} (about the sketch's own axis)
- {"kind":"sweep","sketch":i,"path":[{"kind":"straight","length":l} | {"kind":"bend","radius":r,"angleDegrees":deg,"toward":"x"|"-x"|"y"|"-y"}]} (from the sketch plane up +Z)
- {"kind":"loft","sections":[{"sketch":i,"z":z},...],"smooth"?:bool,"guide"?:{"kind":"nurbs","degree":1..5,"knots":[...],"controlPoints":[[x,y,z],...]}} (one polynomial guide on 2–8 ruled height sections; clamped knots, controls rising along the normal, through a vertex of each section; no weights)
- {"kind":"loft","sections":[{"sketch":i,"z":z0},{"sketch":j,"z":z1}],"guides":[{"kind":"quadratic-bezier","controlPoints":[start,middle,end]},{"kind":"quadratic-bezier","controlPoints":[start,middle,end]}]} (two or three rectangles. For three sections use z = 0, H/2 and H in the horizontal form; each guide at parameter 1/2 must exactly meet its middle rectangle corner. For tilted sections use {sketch, frame:{origin,xAxis,yAxis}} for every section, with identical rigid axes. Three framed sections need exact stations at 0, H/2 and H along the common normal; lateral shifts must reconstruct every shifted frame origin and authored rectangle corner exactly. Points are world-mm [x,y,z]. In the section axes use the minimum-Y corners: minimum X for guide 1, maximum X for guide 2. Put both middle controls halfway between the section planes and keep guide 2's middle X greater than guide 1's in the section axes. The depth-to-width ratio varies linearly within each ruled span. Omit guide and smooth. Studio History can edit the guide controls within the same contact rules.)
- Sheet metal (each with the sheet's rules: "thickness":T, "bendRadius":R (inner), and either "kFactor":K 0–1 (the neutral layer at R + K·T; K from the user's shop, else say it is an estimate) or "bendTable":{"id","sources":[{"id","label","url"?}],"rows":[{"thicknessMM","radiusMM","angleDegrees"?,"kFactor"|"allowanceMM"|"deductionMM","source":id | "estimate":true}]} — the shop's table, a bend outside it refused): {"kind":"sheet-base","sketch":i,…rules,"reverse"?:bool} (a plate T thick from a closed sketch) | {"kind":"sheet-contour","path":[[x,y],…],"side":"left"|"right","width":w,"plane"?:{origin,normal,xAxis},…rules} (an open path, one skin of the sheet, the material to its side looking along it, a bend at each corner, extruded w along the plane's normal; faces .leg<i>.a/.b, .bend<k>.inner/.outer, .start, .end, .front, .back) | {"kind":"sheet-flange","parent":Ref,"edges":[edge name],"length":L,"angleDegrees"?:deg,"bendRadius"?:r,"measure"?:"outer"|"inner"|"tangent","position"?:"material-inside"|"material-outside"|"bend-outside","offsets"?:[a,b],"relief"?:{"kind":"rectangular"|"obround","width":w,"depth":d} | {"kind":"none"},"cornerOverlap"?:"butt"|"partial"|"full","cornerGap"?:g,"overlapRatio"?:r} (an edge flange on a sheet's straight skin edge, bent up from that skin; optional cornerOverlap closes corners with butt/partial/full overlap and cornerGap; with offsets its relief is required, width and depth given — no defaults; the sheet's T is the usual estimate) | {"kind":"sheet-path-flange","parent"?:Ref,"edges"?:[connected edges],"sketch"?:i,"segments"?:[line/arc],"path"?:[[x,y],…],"closed"?:bool,"width"?:W,"height":H,"angleDegrees"?:deg,…rules,"side"?:"left"|"right","direction"?:"up"|"down","measure"?,"position"?} (swept flange along connected G1 lines and tangent arcs — standalone or attached to sheet edges) | {"kind":"sheet-bead","parent":Ref,"face":face name,"sketch"?:i,"segments"?:[line/arc],"path"?:[[x,y],…],"closed"?:bool,"width":W,"depth":D,"draftAngle"?:deg,"filletRadius"?:r,"endCondition"?:"rounded"|"lance"|"flat","direction"?:"up"|"down"} (formed stiffening bead along open or closed lines/arcs on a planar sheet face with flat-pattern form annotation) | {"kind":"sheet-perforate","parent":Ref,"face":face name,"boundarySketch"?:i,"profiles"?:[[line/arc]],"pattern":"hex"|"round"|"square"|"slotted","holeSize":d,"slotLength"?:L,"pitch":p,"pitchY"?:py,"margin"?:m,"bendMargin"?:bm,"angleDegrees"?:deg} (sketch-bounded or full-face sheet perforation array of whole holes with flat-pattern and DXF preservation) | {"kind":"sheet-corner-relief","parent":Ref,"edges":[corner edge name],"shape":"square"|"round","size":s} (a plate's square corner cut off before flanging its two edges; size at least R + T, round √2 that)
- Joinery & CNC corner reliefs: {"kind":"tab-and-slot","plateA":Ref,"edges":[edge name],"plateB":Ref,"faces":[face name],"length":L,"height":H,"count"?:n,"pitch"?:p,"edgeOffset"?:o,"clearance"?:c,"through"?:bool,"slotDepth"?:d} (outputs part0=plateA, part1=plateB) | {"kind":"finger-joint","plateA":Ref,"plateB":Ref,"fingerCount"?:n,"fingerWidth"?:w,"clearance"?:c,"startWithTab"?:bool} (outputs part0=plateA, part1=plateB) | {"kind":"dogbone","parent":Ref,"edges"?:[concave edges],"faces"?:[pocket faces],"bitDiameter":d,"style"?:"classic-dogbone"|"t-bone"|"minimal","flip"?:bool}
- Skeleton (FRf): {"kind":"skeleton","points":[[x,y,z],…],"segments":[[from,to],…],"constraints"?:[{"kind":"fixed"|"coincident"|"length"|"distance"|"angle"|"parallel"|"perpendicular"|"on-axis"|"on-plane"|"along",…}]} (FRg: solved on add and edit; the result's skeletons: status, dof, redundant, free) — no body; frames on it follow its edits ("follows":{"skeleton":k} in place of points and segments; {"sketch":k}: a sketch's straight edges; {"part":id,"sketch":feature id}: a placed part's sketch, base frames only, its revision pinned — get_part_summary's followed_changed says when to relink).
- Frame (FR2): {"kind":"frame","points":[[x,y,z],…],"segments":[[from,to],…],"section":S,"anchor"?,"offset"?,"roll"?,"mirror"?:bool,"up"?,"overrides"?:[{"member":k,"section"?:S,"anchor"?,"offset"?,"roll"?,"mirror"?}]} — a member along each segment (point indices), each its own body (sides part0, part1, …); a member as frame-member's below; mirror turns the section over across its own y axis; faces .m<k>.<role>, .m<k>.start/.end. No two segments on the same points or overlapping on one line. "corners"?:{"default"?:"mitre"|"butt"|"none","at"?:[{"point":i,"kind","through"?:member}]} finishes points where exactly two members end (mitre: both on the halfway plane, the same section turned alike; butt: through runs on, the other ends on its face; none: square, overlapping); left out, no corner is finished; "multi":"order"|"none" (three or more ends: an ordered trim — the first, by "order" or the larger section, runs through, each next trimmed to the envelopes before it); "tee":"butt"|"cope"|"none" (a member ending on another's length); "at" kinds also "cope" (to the through member's envelope), "order" with "order":[members], and "trim":"face"|"envelope" on a butt (a butt on an open side — an angle's leg end, a round tube, a round corner — is refused BUTT_ON_OPEN_SIDE: trim to the envelope); faces .m<k>.start.mitre, .m<k>.end.butt, .m<k>.end.cope, .m<k>.end.trim. "trims"?:[{"member":k,"end":"start"|"end","plane":{"origin","normal"}} | {…,"body":Ref}] trims an end no joint finishes to a plane (run on to meet it) or to an earlier body (not consumed); crossing members are refused MEMBERS_CLASH
- Structural member (FR1): {"kind":"frame-member","section":S,"start":[x,y,z],"end":[x,y,z],"anchor"?:"centroid"|"origin"|"bottom-left"|…|"top-right","offset"?:[dx,dy],"roll"?:deg,"up"?:[x,y,z]} — the section square to the line start→end, extruded its length; the anchor point on the line (default the centroid), the section moved by offset, its y along up (default +Z) made square to the line (a vertical line takes +X), turned roll°. S, every dimension given (no default sizes or radii; ask for the stock's or say they are estimates): {"kind":"rect-tube","width","height","wall","outerRadius","innerRadius"?} | {"kind":"round-tube","diameter","wall"} | {"kind":"angle","legX","legY","thickness","rootRadius","toeRadius"} | {"kind":"channel","height","width","web","flange","rootRadius","toeRadius"?,"flangeSlope"?} | {"kind":"i-beam","height","width","web","flange","rootRadius","toeRadius","flangeSlope"} (I/H: all fields required, including explicit zero; channel new fields omitted = 0; slope rise/run; flange thickness at overhang midpoint) | {"kind":"tslot","size","cells":1|2,"openSlots"?:0–4 (one cell),"opening","lip","undercut","depth","bore"} | {"kind":"sketch","sketch":i} (a closed sketch, holes allowed). Faces by role: .top/.bottom/.left/.right/.round.*, .bore.*, .back.x/.face.y/.root/.toe.x, .web/.tip.top, .<slot>.floor …, and the ends .start/.end
- {"kind":"hole","parent":Ref,"center":[a,b],"radius":r,"axis"?:"x"|"y"|"z","side"?:"min"|"max","depth"?:d} (omit depth for through)
- {"kind":"fillet","parent":Ref,"edges":[names],"radius":r,"section"?:{"kind":"conic","rho":0..1} | {"kind":"g2","tension"?:0..1}} (or "radii":[{"at":[x,y,z],"radius":r,"atEnd"?:true,"fraction"?:0..1}, …] — 2 to 16 points on the edges, the radius varying between them; atEnd: a chain end, followed when earlier features move it; fraction: strictly interior on one native straight edge, with two end radii; then radius is the first point's; any section) | {"kind":"chamfer","parent":Ref,"edges":[names],"distance":d} | {"kind":"shell","parent":Ref,"thickness":t,"open":[face names],"join"?:"sharp"|"arc"}
- {"kind":"union"|"intersect","left":Ref,"right":Ref} | {"kind":"difference","parent":Ref,"tool":Ref} | {"kind":"split","parent":Ref,"axis":"x"|"y"|"z","at":v}
- {"kind":"translate","parent":Ref,"offset":[dx,dy,dz]} | {"kind":"rotate","parent":Ref,"axis":"x"|"y"|"z","angleDegrees":deg} | {"kind":"mirror","parent":Ref,"plane":"xy"|"xz"|"yz"} | {"kind":"scale","parent":Ref,"factor":k} | {"kind":"linear-pattern","parent":Ref,"axis":a,"spacing":s,"count":n} | {"kind":"circular-pattern","parent":Ref,"axis":a,"angleDegrees":deg,"count":n}
Ref = {"node": index of the feature that made a visible body, "side": "solid"} (split halves: "negative"/"positive"). Body key "b5" is {"node":5,"side":"solid"}.`,
    input_schema: { type: 'object', properties: { features: { type: 'array', items: { type: 'object' }, minItems: 1 } }, required: ['features'], additionalProperties: false },
  },
  {
    name: 'edit_feature',
    description: 'Changes an existing feature, as the feature editor does: "values" sets its editable dimensions by key (an extrude also edits its sketch: w, d, c0, c1 for a rectangle; dia, cc0, cc1 for a circle; h height; from; draft — a hole: dia, c0, c1, depth; fillet r; chamfer d; shell t; …). Read list_feature_edit_fields with the index for current keys and values. Or pass a whole replacement "feature" node (same rules as add_features). Use "retainBoxCommand": true to replace one or both extents of a standard Box sketch and retain the editable Box command. Later features follow the edit. Pass expectedRevision from list_feature_edit_fields, query.render or query.rebuild in the same part scope to refuse a stale edit. For a Smooth Turn edit, send only values.smoothTurnAngle in degrees or only values.smoothTurnWidth in mm, with the required expectedRevision. To detach a base-part Extrude to face, send only values.detachToDistance set to true and the current expectedRevision. The current native distance becomes the fixed height. For a terminal Screw, send only values.smoothScrewPitch (mm per revolution) or only values.smoothScrewAngle (degrees), with required expectedRevision. For a supported terminal right drafted wall Offset, coaxial tube wall Offset, or Exact semicylinder wall Offset after a linked inclined upper-cap replacement (including one certified radial through bore), send only values.offsetDistance in signed mm with the required expectedRevision. In a proposal, edit the width of one original standalone Box by passing index 0, expectedRevision and only values.boxVertexEdge (exact native edge name from query.summary), boxVertexEndpoint (from or to on the original +X face), and boxMaxX (absolute target X in mm). For two independent original Boxes, supply boxTargetVertexEdge and boxTargetVertexEndpoint (from or to) on the second Box instead of boxMaxX. This uses its current X coordinate once and leaves that Box unchanged. With two original Boxes, set boxVertexAxis to y to match depth from the +Y source corner to target Y, or to z to match height from the original +Z corner to target Z. In both cases pass index 0. The source opposite face stays fixed. Studio approval is required. To replace the fixed edge of a saved Pivot face, send only values.hingeEdge with its index and the required expectedRevision. Use an exact original-stock edge name from query.edit_fields. For a saved closed annular racetrack Sweep, use the path choice from query.edit_fields. Propose the edit with its index, expectedRevision, and only values.path (a Direct curve ID) and values.pathRevision (that curve’s revision from query.summary). The user approves the copied path in Studio. For an eligible Exact racetrack Sweep, read query.edit_fields. Propose index, expectedRevision, and only values.cavityWidth or values.cavity2AxialDepth (mm), as offered. Studio user approval is required.',
    input_schema: { type: 'object', properties: { index: { type: 'integer' }, values: { type: 'object', additionalProperties: { type: ['number', 'string', 'boolean'] } }, feature: { type: 'object' }, retainBoxCommand: { type: 'boolean', const: true }, expectedRevision: { type: 'string', pattern: '^[a-f0-9]{16}$' },
      sketchChamfer: sketchCornerInput('distance', 'An equal-distance setback at each selected corner'),
      sketchRound: sketchCornerInput('radius', 'A tangent arc at each selected straight corner'),
    }, required: ['index'], additionalProperties: false },
  },
  {
    name: 'delete_feature',
    description: 'Deletes the feature at index and any sketches only it used. Refused while a later feature uses it. Deletion shifts later indices and keeps their feature IDs. Send expectedRevision from query.render or query.rebuild in the same part scope. A stale pin refuses before resolving the index. After a refusal, read the current feature tree before selecting an index again.',
    input_schema: { type: 'object', properties: { index: { type: 'integer' }, expectedRevision: { type: 'string', pattern: '^[a-f0-9]{16}$' } }, required: ['index'], additionalProperties: false },
  },
  {
    name: 'promote_entity',
    description: 'Promote V-E-F-B entity: edge-to-pipe, face-to-extrude, face-to-revolve, or silhouettes-to-carve. Supports dryRun diff preview.',
    input_schema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['edge-to-pipe', 'face-to-extrude', 'face-to-revolve', 'silhouettes-to-carve'] },
        edge: { type: 'string' },
        face: { type: 'string' },
        radius: { type: 'number' },
        distance: { type: 'number' },
        symmetric: { type: 'boolean' },
        angle: { type: 'number' },
        axis: { type: 'string', enum: ['x', 'y'] },
        axisOrigin: { type: 'array', items: { type: 'number' } },
        axisOffsetMm: { type: 'number' },
        body: { type: 'object' },
        booleanOp: { type: 'string', enum: ['new', 'union', 'difference'] },
        viewSketches: { type: 'array', items: { type: 'integer' } },
        views: { type: 'array', items: { type: 'object' } },
        autoAlignCenters: { type: 'boolean' },
        extrusionMarginMM: { type: 'number' },
        softFilletRadius: { type: 'number' },
        dryRun: { type: 'boolean' },
        expectedRevision: { type: 'string', pattern: '^[a-f0-9]{16}$' },
      },
      required: ['mode'],
      additionalProperties: false,
    },
  },
  {
    name: 'inverse_edit',
    description: 'Direct-to-parametric inverse/reverse edit via InverseEditResolver (Class 1/2/3) with receipt and optional dryRun preview.',
    input_schema: {
      type: 'object',
      properties: {
        face: { type: 'string' },
        edge: { type: 'string' },
        delta: { type: 'number' },
        value: { type: 'number' },
        unit: { type: 'string', enum: ['mm', 'deg'] },
        body: { type: 'object' },
        includeDirectAlternative: { type: 'boolean' },
        candidateId: { type: 'string' },
        dryRun: { type: 'boolean' },
        expectedRevision: { type: 'string', pattern: '^[a-f0-9]{16}$' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'delete_face_heal',
    description: 'Remove one or more faces and analytically heal via deleteFacesAndHeal with receipt and optional dryRun preview.',
    input_schema: {
      type: 'object',
      properties: {
        faces: nameList,
        body: { type: 'object' },
        expandCoaxial: { type: 'boolean' },
        dryRun: { type: 'boolean' },
        expectedRevision: { type: 'string', pattern: '^[a-f0-9]{16}$' },
      },
      required: ['faces'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_image_layers',
    description: 'The traced outlines of an attached image (a character, logo, icon or silhouette): its silhouette and its flat colour regions, each with colour, share of the figure, region and hole counts and its box within the silhouette, plus the silhouette\'s aspect ratio. Use it before extrude_image_layer.',
    input_schema: { type: 'object', properties: { image: { type: 'integer', description: 'Image number in this conversation (1 = first; default the latest).' } }, additionalProperties: false },
  },
  photoPairTool,
  proposePhotoPairTool,
  {
    name: 'extrude_image_layer',
    description: 'Builds a solid from a traced image layer: its outline (with holes and separate islands) scaled so the whole silhouette is width mm wide, extruded `height` mm, starting `base` mm off the sketch plane. Every layer of an image uses the same scale and placement, so stacking them makes a relief (a keychain, badge, cookie cutter or figure plaque): the silhouette as the base, then colour layers on top of it (base = the base\'s thickness) to raise details like eyes, mouth and outlines. orientation "flat" lies on XY (thickness up +Z); "standing" stands it on XZ (figure upright, thickness towards −Y, `y` sets the plane). Later run_command union can join the layers into one body.',
    input_schema: {
      type: 'object',
      properties: {
        image: { type: 'integer' }, layer: { type: 'string', description: 'Layer id from get_image_layers (default "silhouette").' },
        width: { type: 'number' }, height: { type: 'number' }, base: { type: 'number' },
        orientation: { type: 'string', enum: ['flat', 'standing'] }, at: { type: 'array', items: { type: 'number' }, description: '[x, y] of the silhouette\'s lower-left corner on the sketch plane (default [0, 0]).' },
        y: { type: 'number', description: 'Standing only: the Y of the sketch plane.' },
      },
      required: ['width', 'height'], additionalProperties: false,
    },
  },
  {
    name: 'inflate_image_layer',
    description: 'A rounded three-dimensional version of a traced image layer (a plush, toy or figure look rather than a flat slab). mode "body": each region of the layer (normally the silhouette) becomes a smooth pebble-like solid, depth mm front to back, symmetric about its mid plane, round all along its rim. mode "bump": each region (eyes, nose, cheeks, buttons, a muzzle) becomes a smooth dome standing depth mm out of the front surface of the inflated silhouette, placed where it is in the picture — pass body_depth (the silhouette\'s depth) and the same width in mm, at and orientation. Filled areas are inflated by their outer outline (small holes, like a nose inside a muzzle, are covered); outline strokes are skipped. Bumps stay separate bodies sunk into the surface.',
    input_schema: {
      type: 'object',
      properties: {
        image: { type: 'integer' }, layer: { type: 'string' }, mode: { type: 'string', enum: ['body', 'bump'] },
        width: { type: 'number' }, depth: { type: 'number' }, body_depth: { type: 'number' },
        orientation: { type: 'string', enum: ['flat', 'standing'] }, at: { type: 'array', items: { type: 'number' } }, y: { type: 'number' },
      },
      required: ['width', 'depth'], additionalProperties: false,
    },
  },
  {
    name: 'measure',
    description: 'Measures one face or edge (area, length, radius), or the distance between two (and the angle between planes or straight edges, the normal distance between parallel planes).',
    input_schema: { type: 'object', properties: { a: oneSelector('A face or edge'), b: oneSelector('An optional second face or edge') }, required: ['a'], additionalProperties: false },
  },
  {
    name: 'set_material',
    description: 'Sets engineering material, display look (color #RRGGBB/null, opacity 0.1..1, name — semantic part name like "Front Splitter", NEVER a material name; omit name when styling multiple bodies so each keeps its part name; group — collapsible Model Tree folder like "Body", "Wheels", "Aero", or null to ungroup), and/or Render PBR appearance (appearance preset e.g. look-cast-aluminium/look-chrome/look-painted-red/look-rubber, metallic 0..1, roughness 0..1, clearcoat 0..1, film 0..1, finish: cast|sand-cast|machined|turned|brushed|knurled|blasted|none) on base-part or part bodies. bodies: body keys (default: all).',
    input_schema: {
      type: 'object',
      properties: {
        material: { type: 'string' },
        color: { type: ['string', 'null'] },
        opacity: { type: ['number', 'null'], minimum: 0.1, maximum: 1 },
        name: { type: ['string', 'null'] },
        group: { type: ['string', 'null'] },
        appearance: { type: ['string', 'null'] },
        metallic: { type: 'number', minimum: 0, maximum: 1 },
        roughness: { type: 'number', minimum: 0, maximum: 1 },
        clearcoat: { type: 'number', minimum: 0, maximum: 1 },
        film: { type: 'number', minimum: 0, maximum: 1 },
        finish: { oneOf: [{ type: 'string' }, { type: 'object' }, { type: 'null' }] },
        bodies: nameList,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'set_stock',
    description: 'Loads machining stock from a person-supplied conversation JSON file, and/or sets allowance per face in mm. file is the attachment reference. Raw rows are refused as ROWS_NOT_FROM_PERSON. File rows merge by id, keeping id, block size [a,b,c] or bar diameter/maxLength, and their original source; remove lists row ids to drop.',
    input_schema: { type: 'object', properties: { file: { type: 'string' }, rows: { type: 'array', description: 'Refused: use a person-supplied file.', items: { type: 'object' } }, remove: { type: 'array', items: { type: 'string' } }, allowance: { type: 'number' } }, additionalProperties: false },
  },
  {
    name: 'set_casting',
    description: 'Sets a casting pattern\'s inputs (IM8b): machined, the faces machined after casting (flat ones get the machining allowance on the pattern); allowance, your machining allowance (mm a face; unset: the process\'s table by the part\'s size); shrink, your shrinkage (a ratio, mm/mm; unset: the table\'s by the alloy and size); gate, where the metal comes in ([x, y, z] mm on the part: the report\'s hot spots are fed from it, IM8c). The manufacturability report shows them and their sources; cad-cli pattern writes the pattern.',
    input_schema: { type: 'object', properties: { machined: { type: 'array', items: { type: 'string' } }, allowance: { type: 'number' }, shrink: { type: 'number' }, gate: { type: 'array', items: { type: 'number' } } }, additionalProperties: false },
  },
  {
    name: 'set_parameters',
    description: 'The part\'s named parameters (O21), all or nothing, in this order: add {name: value} new ones; set {name: value} existing ones; rename {from: to} (every use follows); bind [{feature: index or id, value: its key as edit_feature names it, parameter}] a feature\'s value to one (it then follows the parameter); remove [name] (each use keeps its value). Values in mm, or degrees where bound to an angle. Then evaluated: one that does not build is refused, the part unchanged. An exact nested leaf path such as "p1/p2" is supported only as the single operation of a root proposal with one existing parameter in "set". Studio approval is required.',
    input_schema: { type: 'object', properties: { add: { type: 'object', additionalProperties: { type: 'number' } }, set: { type: 'object', additionalProperties: { type: 'number' } }, rename: { type: 'object', additionalProperties: { type: 'string' } }, bind: { type: 'array', items: { type: 'object', properties: { feature: { type: ['integer', 'string'] }, value: { type: 'string' }, parameter: { type: 'string' } }, required: ['feature', 'value', 'parameter'], additionalProperties: false } }, remove: { type: 'array', items: { type: 'string' } } }, additionalProperties: false },
  },
  {
    name: 'set_frame_stock',
    description: 'Loads frame stock from a person-supplied conversation JSON file, and/or sets the saw kerf in mm. file is the attachment reference. Raw rows are refused as ROWS_NOT_FROM_PERSON. File rows merge by id, keeping id, length or lengthMM, count, section and source; remove lists row ids to drop.',
    input_schema: { type: 'object', properties: { file: { type: 'string' }, rows: { type: 'array', description: 'Refused: use a person-supplied file.', items: { type: 'object' } }, remove: { type: 'array', items: { type: 'string' } }, kerf: { type: 'number' } }, additionalProperties: false },
  },
  {
    name: 'set_frame_sections',
    description: 'Loads section rows or a section table from a person-supplied conversation JSON file. file is the attachment reference; raw rows are refused as ROWS_NOT_FROM_PERSON. remove lists unused row ids. Original source or estimate is retained, with file/turn/hash receipts. Existing members using a replaced row are evaluated before the change is kept.',
    input_schema: { type: 'object', properties: { file: { type: 'string' }, rows: { type: 'array', description: 'Refused: use a person-supplied file.', items: { type: 'object' } }, remove: { type: 'array', items: { type: 'string' } } }, additionalProperties: false },
  },
  {
    name: 'set_welds',
    description: 'Sets the person\'s welds on the part\'s frame joints (FRd1): welds [{joint (an id from weld_list), kind? fillet | butt, size? mm, allRound?, inner? (whether the end\'s inner loop, a tube\'s bore, is welded: yours to say, none assumed), notes?}] replace a joint\'s record; remove: joint ids. Unset, the rule\'s weld: a butt weld at a mitre, a fillet elsewhere, the thinner wall as its size (an estimate). beadOwnership: {version:1, policy:"equal-length"} opts into shared material ownership; null removes it; absent retains it. A policy-only edit is allowed. No policy is added automatically.',
    input_schema: { type: 'object', properties: { welds: { type: 'array', items: { type: 'object' } }, remove: { type: 'array', items: { type: 'string' } }, beadOwnership: { anyOf: [{ type: 'object', properties: { version: { const: 1 }, policy: { const: 'equal-length' } }, required: ['version', 'policy'], additionalProperties: false }, { type: 'null' }] } }, additionalProperties: false },
  },
  {
    name: 'weld_list',
    description: 'The frame\'s weld joints read off the geometry (FRd1): {joints [{label W1…, id, kind mitre | butt | on-face, body, end, meets, face, seamLength (the end face\'s outer loop), seamBasis exact | mesh, innerLoop {length, welded: yours, null when not said} | null, weldDistance, at, centre, weld {kind, size, sizeBasis set | estimate | none, allRound, notes?}}], totals {count, seamLength}, orphaned (records whose joint is gone), notes}. Say estimated sizes are estimates.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'fit_clearance',
    description: 'A hole–shaft fit from the user\'s fit tables (none built in): hole and shaft faces (their classes as set, or hole_class / shaft_class) — the limits, the least and greatest clearance (µm, negative interference) and kind, and the pair at MMC and LMC by the kernel (overlap, the axes\' offset, the margin; contradicted when a clearance fit meets at MMC); or hole_class, shaft_class and size (mm) alone — the limits. A class with no row for the size says what to load (FIT_TABLE_MISS). Say an estimate row is an estimate.',
    input_schema: { type: 'object', properties: { hole: { type: 'string' }, shaft: { type: 'string' }, hole_class: { type: 'string' }, shaft_class: { type: 'string' }, size: { type: 'number' } }, additionalProperties: false },
  },
  {
    name: 'rebuild_report',
    description: 'The part built from nothing with its features timed (read only): each feature\'s wall time and kernel calls (Booleans, tessellations, sweeps, shells, finishes), the slowest, and the mates that cannot be met with the loops among them, at the document\'s revision. Display meshes, placed copies and other parts are not timed.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'mass_properties',
    description: 'Each body\'s volume, surface area, mass by its material (none set: aluminium, said as assumed), centroid, inertia about it (kg·m²) and box. Surface area is in mm². areaPrecision full reports the current area before output rounding and identifies its source. Use the Model revision from query.rebuild and, with Direct geometry, the Direct revision from query.summary in the same part.',
    input_schema: { type: 'object', properties: {
      bodies: { ...nameList, description: 'Body keys (default: all).' },
      areaPrecision: { type: 'string', enum: ['full'] },
      expectedRevision: { type: 'string', description: 'Model revision from query.rebuild.' },
      expectedDirectRevision: { type: 'string', description: 'Direct revision from query.summary.' },
    }, additionalProperties: false },
  },
  {
    name: 'interference',
    description: 'Every pair of bodies (or of those given): overlapping pairs with the overlap\'s volume, the others\' smallest clearance and where.',
    input_schema: { type: 'object', properties: { bodies: { ...nameList, description: 'Body keys (default: all).' } }, additionalProperties: false },
  },
  {
    name: 'section',
    description: 'A section across x, y or z at a position: each body it cuts, with the cut\'s area, its regions and its box. The part is not changed.',
    input_schema: { type: 'object', properties: { axis: { type: 'string', enum: ['x', 'y', 'z'] }, at: { type: 'number' } }, required: ['axis', 'at'], additionalProperties: false },
  },
  {
    name: 'probe_surface',
    description: 'Casts 1..64 rays onto the evaluated 3D bodies and returns the exact surface hit point [x,y,z] (mm), outward normal, body key/name, and face name for each ray. Ideal for finding exact heights or contours on Loft/freeform bodies before placing windshields, trim, badges, or struts. Omit the coordinate along an axis-aligned dir (e.g. {x: 120, y: 0, dir: "-z"}) to start automatically outside the part bounds. Pass all: true to return every intersection along each ray.',
    input_schema: {
      type: 'object',
      properties: {
        points: {
          type: 'array',
          minItems: 1,
          maxItems: 64,
          items: {
            type: 'object',
            properties: {
              x: { type: 'number' },
              y: { type: 'number' },
              z: { type: 'number' },
              dir: { description: 'Ray direction: "-z" (default), "+z", "-x", "+x", "-y", "+y", or [dx, dy, dz].' },
            },
            additionalProperties: false,
          },
        },
        x: { type: 'number', description: 'Single-ray shorthand X (mm).' },
        y: { type: 'number', description: 'Single-ray shorthand Y (mm).' },
        z: { type: 'number', description: 'Single-ray shorthand Z (mm).' },
        dir: { description: 'Single-ray shorthand direction (default "-z").' },
        bodies: { ...nameList, description: 'Body keys to test (default: all visible bodies).' },
        all: { type: 'boolean', description: 'Return all intersections along each ray sorted near-to-far (default: false, nearest hit only).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'wall_thickness',
    description: 'A body\'s thinnest wall (inward from each face to the next wall) with where and on which face; with "below", every face thinner than that.',
    input_schema: { type: 'object', properties: { body: { type: 'string' }, below: { type: 'number' } }, additionalProperties: false },
  },
  {
    name: 'draft',
    description: 'Draft of a body\'s walls against a pull direction (default +Z), from exact normals — flat and curved faces: each wall\'s least angle in degrees (negative: facing against the pull), its range and class (drafted, steep, straddle: n·d takes both signs, a parting line crosses it), and those under draftMin (default 1).',
    input_schema: { type: 'object', properties: { body: { type: 'string' }, pull: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }, draftMin: { type: 'number' } }, additionalProperties: false },
  },
  {
    name: 'check_stability',
    description: 'Static tipping stability of the evaluated solid bodies (and placed assembly instances) on a support plane: computes composite centre of mass, support polygon convex hull, signed margin (mm; >0 inside, <0 tipping), status (stable | marginal | tipping), and tipping edge. Changes nothing.',
    input_schema: {
      type: 'object',
      properties: {
        datumZ: { type: 'number', description: 'Support plane elevation Z (mm; default: lowest contact Z).' },
        minMarginMm: { type: 'number', description: 'Minimum required stability margin in mm (default 0).' },
        gravity: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'Gravity vector (default [0, 0, -1]).' },
        includeInstances: { type: 'boolean', description: 'Include visible placed assembly instances (default true).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'simulate_drop_settle',
    description: 'Simulates dropping a solid body under gravity onto a horizontal datum plane and reports its settled pose, height delta (mm), tilt angle (degrees), contact status, and resting stability. Changes nothing.',
    input_schema: {
      type: 'object',
      properties: {
        datumZ: { type: 'number', description: 'Datum plane elevation Z in mm (default 0 or body bottom).' },
        dropHeightMm: { type: 'number', description: 'Initial height above datumZ in mm (default: current position).' },
        durationSec: { type: 'number', description: 'Maximum simulation duration in seconds (default 5).' },
        body: { type: 'string', description: 'Body key to simulate (default: first solid body).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'check_motion_clearance',
    description: 'Samples an articulated assembly move from "from" to "to" (joint values in degrees or mm) using FK poses and exact narrow-phase mesh clearance, returning colliding status, minimum clearance (mm), worst step, and exact offending part and persistent face IDs. Changes nothing.',
    input_schema: {
      type: 'object',
      properties: {
        to: { type: 'object', additionalProperties: { type: 'number' }, description: 'Target joint values by joint key (deg/mm).' },
        from: { type: 'object', additionalProperties: { type: 'number' }, description: 'Starting joint values by joint key (default: 0).' },
        steps: { type: 'integer', minimum: 1, maximum: 200, description: 'Number of trajectory samples (default 16).' },
        minClearanceMm: { type: 'number', minimum: 0, description: 'Minimum required clearance in mm (default 0).' },
        stopOnFirstCollision: { type: 'boolean', description: 'Stop after the first collision (default false).' },
      },
      required: ['to'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_requirements',
    description: 'Keeps the brief as requirements, each with a check that can be run: {id, source (the user\'s words, quoted exactly as they wrote them: checked against the conversation, SOURCE_NOT_SAID; a requirement you derived is assumed), hard (true: must hold), basis (stated | assumed | ambiguous), subject?, assume?, check: {op: "==" | "<=" | ">=" | "between", query: {fn, …}, value | min and max, tol?, unit?} | {kind: "stability", minMarginMm?, datumZ?, includeInstances?}}. query.fn: bbox {axis, body?}, volume {body?}, mass {body?}, stability {minMarginMm?, datumZ?, includeInstances?}, count_solids, count_faces_of_kind {kind: plane | curved, body?}, distance_between {a, b}, radius {face}, hole_diameter {face}, radial_wall {a, b: exact native face names on one current Exact cylinder Thicken or supported edit, mm}, planar_wall {a, b: exact normal and reverse skin names of one current Exact planar Thicken output, mm}, min_wall {body?}, draft_min {body?, pull?}, clearance {a, b: body keys}, gear_center_distance | gear_backlash | gear_contact_ratio | gear_clearance {a, b: the feature ids n<k> of two spur gears, or of a gear and a rack (then the centre distance is the gear axis from the rack pitch line); gear_clearance is minus the depth when the teeth cross}, library_check {feature: the id n<k> of a library part, check: the id of one of its rules — the margin it reports, unknown without its context}, hole_alignment {board: base or a part id holding the board (an imported PCB), features?: standoff ids — the largest offset in mm of their screw axes from its holes}, overhang_area {body?, direction?: build direction, default [0, 0, 1] — the area past the printing process limit}, print_rule {rule: wall | wall-rec | hole | horizontal-hole | gap | cavity | bed-fit | overhang | warp | tip, direction?}, subd_deviation {body?, at?: all | crease — the largest distance of a SubD body’s caps from the limit surface, in mm; crease: only those at crease, corner or boundary vertices}. Faces and edges by name or selector. Write them before modelling. Adds to (or with replace: true, replaces) those there; an id given again replaces its requirement.',
    input_schema: { type: 'object', properties: { requirements: { type: 'array', items: { type: 'object' } }, replace: { type: 'boolean' } }, required: ['requirements'], additionalProperties: false },
  },
  {
    name: 'cut_list',
    description: 'The frame members\' cut list (FR4a): identical members on one row — {rows [{item, quantity, section, material, axisLengthMM (the centroidal axis between the end planes; by volume where an end is coped or trimmed to an envelope or a body: fromVolume), longPointMM, ends [{end, kind (square | mitre | butt | through | cope | trim), mitreDegrees (about the section\'s y), bevelDegrees (about its x)}], massKG each, totalMassKG, pieces: body keys}], totals {quantity, axisLengthMM, massKG}}. Masses use the materials library\'s densities, every one an estimate: say so. nesting (FRb): with stock lengths loaded (set_frame_stock), {bars [{stock, section, lengthMM, pieces, used, kerf, offcut}], sections [{method exact | first-fit-decreasing, stock, lowerBound, optimal, note?}], totals {bars, stock, pieces, kerf, waste}, kerf {mm, basis}, unplaced}; else {error}. csv: true adds the CSV.',
    input_schema: { type: 'object', properties: { csv: { type: 'boolean' } }, additionalProperties: false },
  },
  {
    name: 'check_spec',
    description: 'validate: true also runs the checks on cheap mutants (bodies scaled, parameters ±15%, a subject\'s feature suppressed, a stub box) and lists those that cannot fail (vacuous), cannot be tried (unverified) or are declared invariant. Every report carries the policy: the best snapshot, rounds without progress, a restart hint after two. Runs every requirement\'s check against the part as it stands: {model_hash, summary {pass, fail, unknown, hard_failing}, failures [{req_id, check, measured, expected, delta, entities, feature, hint}], unknowns [{req_id, why}]}; passes as counts only. A mass check on a body without a material is unknown. To check one named radial_wall or planar_wall on a pending Exact Thicken proposal, pass requirement, proposal, expectedProposalRevision and expectedDirectRevision from the same image review. This reads the pinned candidate without updating policy.',
    input_schema: { type: 'object', properties: { validate: { type: 'boolean' }, requirement: { type: 'string' }, proposal: { type: 'string' },
      expectedProposalRevision: { type: 'string' }, expectedDirectRevision: { type: 'string' } }, additionalProperties: false },
  },
  {
    name: 'apply_ops',
    description: 'Several tool calls as one change, all or nothing: ops [{tool, args, opId?}] run in order, each on what the one before left; one refused and none is applied. dryRun: true tries them and returns what would change (the feature-tree diff, the facts\' change, references that would break) without applying. An opId applied before is skipped, so a retried batch does not apply twice.',
    input_schema: { type: 'object', properties: { ops: { type: 'array', items: { type: 'object', properties: { tool: { type: 'string' }, args: { type: 'object' }, opId: { type: 'string' } }, required: ['tool'] } }, dryRun: { type: 'boolean' } }, required: ['ops'], additionalProperties: false },
  },
  {
    name: 'run_script',
    description: 'Builds or changes the part with a short script, all or nothing (as apply_ops): each command or feature call in it runs as that tool call, in order; the first refusal or error stops it with its line and nothing is applied. dryRun: true tries it and returns what would change. The result lists each call with its line and the feature ids it made, and the names the script set. The language (JS-like): `const x = expr` (or `const a = 1, b = 2`), `for (const i of range(n)) { … }`, `if (c) { … } else { … }`, `//` comments; numbers, "strings", [lists], {objects}, + - * / %, comparisons, && || !, a ? b : c. A command is called by its name with "-" as "_" — box, cylinder, hole, fillet, chamfer, shell, linear_pattern, union, … — as cmd(selection?, {values}), values by run_command\'s keys; it returns a handle to the feature it made: h.top, h.bottom, h.cut, h.side0 (or h.side(2), h.side("e3")) are its faces, h.body its body, h.id its id. edge(faceA, faceB) is the edge between two faces; face({normal: [0, 0, 1], pick: "max"}) a face by direction; a selection may be a list. feature({kind: …}) adds a feature node (as add_features takes it; a handle in it is that feature\'s index, ref(h, side) a body reference); edit(h, {values}) and remove(h) edit or delete one; node("f3") or node(index) is a feature there before. requirements([{id, source, hard?, check}]) sets the requirements (as set_requirements); brief({field: {value, basis, source?, why?}}) the brief (as set_brief). Built in: range, min, max, abs, sqrt, round, floor, ceil, sin, cos, tan (degrees), PI. Example: const p = box({w: 80, d: 40, h: 8}); for (const i of range(3)) { hole(p.top, {d: 5, x: 20 + 20 * i, y: 20}) } fillet([edge(p.top, p.side0)], {radius: 1}). At most 200 calls, 2000 loop iterations, 20 000 characters.',
    input_schema: { type: 'object', properties: { source: { type: 'string', description: 'The script.' }, dryRun: { type: 'boolean' }, allowAssembly: { type: 'boolean' } }, required: ['source'], additionalProperties: false },
  },
  {
    name: 'checkpoint',
    description: 'Keeps the part as it is under a name, to restore or compare later (this session; the last 20).',
    input_schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false },
  },
  {
    name: 'restore',
    description: 'Puts the part back as a checkpoint kept it.',
    input_schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false },
  },
  {
    name: 'diff',
    description: 'What changed between two states of the part, feature by feature (by stable id: added, changed before → after, deleted, moved), and in parameters and requirements. from and to: a checkpoint name, "best" or "current" (default).',
    input_schema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, additionalProperties: false },
  },
  {
    name: 'propose',
    description: 'Proposes a change without making it: title, ops (as apply_ops takes them), plan (a few lines: what and why), requirements (the ids it serves). The ops are tried on a copy; the result is the feature-tree diff, the facts\' change, references it would break, the checks before and after, and a risk badge. The part stays as it is: the user accepts or rejects the proposal in the studio, and rejected ones are kept. Propose instead of changing when the user asks for options or a review, or when the change is risky (deletes features, breaks references or hard requirements). Changes to an assembly (add_part, place_part, delete_part, a part tool with "part"), its mates, the drawing or a locked part can only be proposed: ops may hold those tools too (add_part ids run p1, p2, … in order, so later ops can name them). For a static nested leaf, use one parameter set operation with the full path as "part". A stale nested proposal requires a new proposal.',
    input_schema: { type: 'object', properties: { title: { type: 'string' }, ops: { type: 'array', items: { type: 'object', properties: { tool: { type: 'string' }, args: { type: 'object' }, opId: { type: 'string' } }, required: ['tool'] } }, plan: { type: 'string' }, requirements: { type: 'array', items: { type: 'string' } } }, required: ['title', 'ops'], additionalProperties: false },
  },
  {
    name: 'accept_proposal',
    description: 'Accepts an open proposal as the agent, when the autonomy the user set allows it: L3 low or medium risk changing no hard requirement, L4 any breaking no hard requirement; never one needing the user\'s approval (an assembly, mates, a drawing, a locked part). leave_out: feature ids of the proposal to leave out (what depends on them goes too). A proposal made on a part that has changed since is first made again on the part as it is and returned (rebased, not accepted): read it, then call again.',
    input_schema: { type: 'object', properties: { id: { type: 'string' }, leave_out: { type: 'array', items: { type: 'string' } } }, required: ['id'], additionalProperties: false },
  },
  {
    name: 'list_proposals',
    description: 'The open proposals (all: true for accepted and rejected ones too, with who decided, when and why): id, title, summary, risk, and stale when the part changed since. Open Direct Ruled, Guided Fill and Exact Thicken proposals include directReviewRevision for query.render. Open proposals that support pinned model review include modelReviewRevision for query.render. Open proposals include proposalRevision for drawing review.',
    input_schema: { type: 'object', properties: { all: { type: 'boolean' } }, additionalProperties: false },
  },
  {
    name: 'restore_best',
    description: 'Puts the part back to the best snapshot check_spec has seen for the current requirements in this session. A snapshot with all hard requirements passing ranks first, then more total passes, then smaller misses. The best snapshot may still have unmet requirements.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'render_views',
    description: 'Front, top, right and isometric views. For solid views without a section, opposite orientation shows back and left. Solids use exact hidden lines and Set-of-Mark labels (labels: faces, edges, both, or none; legend lists faces and edgeLegend lists edges). Use highlight to fill faces red, section to cut along an axis, explode (0 < explode <= 3) to separate multi-body solids, or diff: true for a deterministic Before/After visual diff (against turnBase or an open proposal). For Direct-only views, pass expectedDirectRevision. To render an open Direct Ruled, Guided Fill or Exact Thicken candidate on a copy, also pass proposal and expectedProposalRevision. The result gives the proposal pin, baseDirectRevision and candidate geometry revision. Direct sheet views list exact IDs in directObjects. For a model proposal with modelReviewRevision, pass the base expectedRevision, proposal and its modelReviewRevision as expectedProposalRevision, without highlight or section. A verified locked-reference plate returns throughBorePlates with both openings and the exact wall names for inspection. For a saved closed racetrack path proposal, racetrackPathEdit reports the before and after rail, analytic exterior bounds, and the straight bore faces for inspection. For a saved rectangular racetrack cavity width proposal, racetrackCavityWidthEdit reports native width, depth, wall clearance and signed volumes. For a paired racetrack cavity depth proposal, racetrackCavityDepthEdit reports axial intervals, the separating web, preserved shell hashes, and movedWallFaces for inspection. A paired rectangular racetrack access Subtract reports the removed stock volume and native port wall names in racetrackAccess. A placed rectangular extrusion height proposal returns placedHeightEdit with the changed and control occurrences in world coordinates. Use the occurrence-qualified face names from its views for native inspection. The returned candidate.reviewRevision pins its image for inspection. imageSha256 identifies the returned PNG. A supplied pin refuses changed input.',
    input_schema: { type: 'object', properties: { expectedRevision: { type: 'string', pattern: '^[a-f0-9]{16}$', description: 'The revision from query.rebuild for this same part scope; omit for an unpinned solid read.' },
      expectedDirectRevision: { type: 'string', pattern: '^[a-f0-9]{64}$', description: 'The direct_revision from query.summary for Direct or candidate review.' },
      proposal: { type: 'string', description: 'An open proposal ID from proposals.list (for candidate review or visual diff).' },
      expectedProposalRevision: { type: 'string', pattern: '^[a-f0-9]{64}$', description: 'The directReviewRevision or modelReviewRevision for this proposal from proposals.list.' },
      orientation: { type: 'string', enum: ['standard', 'opposite'], description: 'Use opposite for back and left views of a solid.' },
      labels: { type: 'string', enum: ['faces', 'edges', 'both', 'none'], description: 'Set-of-Mark label overlay mode (default faces).' },
      explode: { type: 'number', exclusiveMinimum: 0, maximum: 3, description: 'Radial explosion factor (0 < explode <= 3) for multi-body views.' },
      diff: { type: 'boolean', description: 'Render a Before/After visual diff against turnBase or the given proposal.' },
      highlight: { ...nameList, description: 'Face names to fill red.' }, section: { type: 'object', properties: { axis: { type: 'string', enum: ['x', 'y', 'z'] }, at: { type: 'number' } }, required: ['axis', 'at'], additionalProperties: false } }, additionalProperties: false },
  },
  {
    name: 'inspect',
    description: 'Face and edge details, or exact native planes and cylinders by face name. For a pending Exact Thicken, pass faces with proposal, expectedProposalRevision and expectedDirectRevision from query.render. For a pending model image, pass faces with proposal, expectedRevision for the unchanged base, expectedProposalRevision from proposals.list and expectedReviewRevision from candidate.reviewRevision in query.render. For current native faces, pass faces and expectedRevision from query.rebuild or query.render. For a Direct join pass curve, parameter and expectedDirectRevision. For an untrimmed Direct surface point pass surface, u, v and expectedDirectRevision. For native Guided Fill evidence, pass guidedFill and expectedDirectRevision. A pending Guided Fill also takes its proposal and expectedProposalRevision. A saved result takes its exact surface ID in guidedFill.',
    input_schema: { type: 'object', properties: {
      faces: selectorList('Faces'), edges: selectorList('Edges'),
      curve: { type: 'string', description: 'A visible Direct curve ID from query.summary.' },
      parameter: { type: 'number', description: 'The exact native parameter of the join.' },
      surface: { type: 'string', description: 'A visible untrimmed Direct surface ID from query.summary.' },
      u: { type: 'number', description: 'The native u parameter of the surface point.' },
      v: { type: 'number', description: 'The native v parameter of the surface point.' },
      guidedFill: { type: 'object', properties: {
        seam: { type: 'string' }, first: { type: 'string' }, second: { type: 'string' }, guide: { type: 'string' }, donor: { type: 'string' },
        surface: { type: 'string', description: 'Exact current output ID from query.render. Omit for a pending proposal.' },
      }, required: ['seam', 'first', 'second', 'guide', 'donor'], additionalProperties: false },
      expectedDirectRevision: { type: 'string', pattern: '^[a-f0-9]{64}$', description: 'The direct_revision from query.summary.' },
      expectedRevision: { type: 'string', pattern: '^[a-f0-9]{16}$', description: 'The current part revision, or the base revision for pending model inspection.' },
      proposal: { type: 'string', description: 'The open proposal ID from the pinned candidate image.' },
      expectedProposalRevision: { type: 'string', pattern: '^[a-f0-9]{64}$', description: 'The directReviewRevision or modelReviewRevision for the pending proposal.' },
      orientation: { type: 'string', enum: ['standard', 'opposite'], description: 'Repeat the orientation of a pending solid image.' },
      expectedReviewRevision: { type: 'string', pattern: '^[a-f0-9]{64}$', description: 'The candidate.reviewRevision from the same pending model image.' },
    }, additionalProperties: false },
  },
  {
    name: 'select',
    description: 'Highlights faces, edges or bodies in the user’s viewport when the turn ends (for example to show what was filleted). Does not change the part.',
    input_schema: { type: 'object', properties: { faces: selectorList('Faces'), edges: selectorList('Edges'), bodies: nameList }, additionalProperties: false },
  },
  ...CAGE_TOOLS,
  ...DRAWING_TOOLS,
];

/** CG6 (DA-8): the document's versions and branches (versions/tools.ts) — the whole document, not a part's. */
const VERSION_TOOLS: ToolDefinition[] = [
  { name: 'make_version', description: 'Keeps the part as it is as a named version on the current branch (the first makes the version log). Versions live with the studio\'s open project; without one, for this session. Refused when nothing changed since the branch\'s last version, or the name is taken.', input_schema: { type: 'object', properties: { name: { type: 'string' }, note: { type: 'string' } }, additionalProperties: false } },
  { name: 'list_versions', description: 'The branches (name, head, the version each started from), the current one, and a branch\'s versions newest first (id, name, note, time, who, merge). branch: default the current.', input_schema: { type: 'object', properties: { branch: { type: 'string' } }, additionalProperties: false } },
  { name: 'restore_version', description: 'Puts the part back as a version kept it (id or name). Nothing is lost: the history stays, and making a version of it adds one on top.', input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false } },
  { name: 'compare_versions', description: 'What changed from one state to another: features added, removed, edited (each field, from → to) or moved, by stable id; parameters, configurations, mates and placed parts; other fields by name. from and to: a version id or name, "latest" (the branch\'s last version) or "current" (the part as it is); default from "latest" to "current".', input_schema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, additionalProperties: false } },
  { name: 'approved_requirement_evidence', description: 'Reads the original and user-approved checks for one nested leaf. from and to are exact saved IDs from history.versions. part is the full leaf path. Optional later is a third saved ID for a follow-up check: all three must be consecutive on one branch without a merge. A missing snapshot requires repeating the request on the next turn. This only reads saved documents.', input_schema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, part: { type: 'string' }, later: { type: 'string' } }, required: ['from', 'to', 'part'], additionalProperties: false } },
  { name: 'make_branch', description: 'A branch made at a version (from: id or name; default the current branch\'s last). It is not switched to.', input_schema: { type: 'object', properties: { name: { type: 'string' }, from: { type: 'string' } }, required: ['name'], additionalProperties: false } },
  { name: 'switch_branch', description: 'Works on another branch: its last version becomes the part. Refused while the part has changes not made into a version (make_version first, or discard: true drops them).', input_schema: { type: 'object', properties: { branch: { type: 'string' }, discard: { type: 'boolean' } }, required: ['branch'], additionalProperties: false } },
  { name: 'merge_branch', description: 'Brings another branch\'s work into the current one, from the version both started from: features, parameters, mates and placed parts changed on one side merge; the same thing changed differently on both is a conflict. Conflicts come back as data ({code, where, message, ours, theirs}) and nothing is merged: call again with resolve: {where: "ours" | "theirs"} for each ("ours": the current branch). A feature one side deleted while the other built on it: "ours"/"theirs" keeps it from the side that has it, or drops what uses it. The part must be its branch\'s last version (make_version first).', input_schema: { type: 'object', properties: { from: { type: 'string' }, resolve: { type: 'object', additionalProperties: { type: 'string', enum: ['ours', 'theirs'] } } }, required: ['from'], additionalProperties: false } },
];

/** `response_format` on the tools that list the part (A2.4). */
const RESPONSE_FORMAT = { type: 'string', enum: ['concise', 'detailed'], description: 'concise: facts and what changed only; detailed: every body\'s faces and edges (paged); default: those when the part is small.' };
for (const t of PART_TOOLS) if (MUTATORS.has(t.name) || t.name === 'get_part_summary') (t.input_schema as { properties: Record<string, unknown> }).properties.response_format = RESPONSE_FORMAT;
/** `because` on the tools that change the part (A3.2): why a change may break a hard requirement that passed. */
for (const t of PART_TOOLS) if (MUTATORS.has(t.name) && t.name !== 'set_requirements') (t.input_schema as { properties: Record<string, unknown> }).properties.because = { type: 'string', description: 'Why this change may break a hard requirement that passed at the last check (else such a change is refused).' };

/** A9-2: tools that are a part's own but not part tools (they read or write the document's settings): they take `part` too. */
export const PART_SCOPED: ReadonlySet<string> = new Set(['check_printability', 'orient_for_print', 'set_brief', 'get_brief']);
const PART_ARGUMENT = { type: 'string', description: 'The part to work on: an instance id from add_part (default "base", the document\'s own part).' };
const withPartArgument = (t: ToolDefinition): ToolDefinition => PART_SCOPED.has(t.name) ? { ...t, input_schema: { ...t.input_schema, properties: { ...(t.input_schema.properties as object), part: PART_ARGUMENT } } } : t;
/** Each tool's arguments, from its schema (`part` on the part tools); null for a schema that takes any. */
let argumentsOf: Map<string, ReadonlySet<string> | null> | null = null;
/** Whether a tool takes an argument (a schema that takes any: yes). */
export function takesArgument(name: string, key: string): boolean { return !unknownArguments(name, { [key]: true }); }
/** Why a call's arguments are refused (UNKNOWN_ARGUMENT, naming each and what the tool takes), or null. */

export function unknownArguments(name: string, args: Record<string, unknown>): string | null {
  argumentsOf ??= new Map(TOOLS.map(t => { const sc = t.input_schema as { properties?: Record<string, unknown>; additionalProperties?: unknown }; return [t.name, sc.additionalProperties === false ? new Set(Object.keys(sc.properties ?? {})) : null]; }));
  const takes = argumentsOf.get(name);
  if (!takes) return null;
  const extra = Object.keys(args).filter(k => !takes.has(k));
  if (!extra.length) return null;
  const v2 = V2_OF.get(name), shown = v2 ?? name, list = [...takes].join(', ') || 'none';
  return `[UNKNOWN_ARGUMENT] ${shown} takes no ${extra.map(k => `"${k}"`).join(', ')}: its arguments are ${list}.${extra.includes('part') ? ' It works on the whole document, not one part.' : ''}`;
}

/** Part tools take `part` (an instance id; default the base part); then the assembly tools. */
export const TOOLS: ToolDefinition[] = [
  { name: 'load_rows', description: 'Loads strict shop rows only from a JSON file supplied by the person in this conversation. file is an opaque reference listed with the user attachments, never a path, URL, inline rows or suppliedBy claim. Keeps the original source/estimate and adds a file/turn/hash receipt per row. Kinds use the existing domain validators. fits accepts tables, sections accepts section rows or a section table, stock is machining stock, frame-stock is bar lengths, fasteners are bought screws, bolts, nuts and washers (kind, size as M6, lengthMM, designation; a fastener placed as its own part is the BOM line of the row of its kind, size and length). bend requires feature: the index of an existing sheet-base or sheet-contour, whose bend table is replaced. All edits keep the current proposal and approval gates.', input_schema: { type: 'object', properties: { kind: { type: 'string', enum: [...ROW_KINDS] }, file: { type: 'string' }, feature: { type: 'integer', minimum: 0 }, part: PART_ARGUMENT }, required: ['kind', 'file'], additionalProperties: false } },
  ...PART_TOOLS.map(t => t.name === 'select' || t.name === 'subd_scale' || t.name === 'subd_rotate' ? t : { ...t, input_schema: { ...t.input_schema, properties: { ...(t.input_schema.properties as object), part: PART_ARGUMENT } } }),
  {
    name: 'list_native_joints',
    description: 'Lists shared native edges on one base body in the session snapshot. Use a body key from query.summary. Returns IDs and a revision for query.edge_continuity and query.edge_curvature.',
    input_schema: { type: 'object', properties: { body: { type: 'string', minLength: 1 } }, required: ['body'], additionalProperties: false },
  },
  {
    name: 'measure_edge_curvature',
    description: 'Reads sampled curvature magnitude and world vector in inverse mm along one native curve. Use body, edge ID and revision from query.native_joints. Samples stay within the original knot spans.',
    input_schema: { type: 'object', properties: {
      body: { type: 'string', minLength: 1 }, edgeId: { type: 'string', minLength: 1 }, expectedRevision: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    }, required: ['body', 'edgeId', 'expectedRevision'], additionalProperties: false },
  },
  {
    name: 'measure_edge_continuity',
    description: 'Measures sampled face-normal angles in degrees on one native joint. Use the body, edge ID and revision from query.native_joints. Optional curvature reports sampled transverse normal curvature in inverse mm on tangent joins. Unsupported joints refuse. No full-edge certification.',
    input_schema: { type: 'object', properties: {
      body: { type: 'string', minLength: 1 }, edgeId: { type: 'string', minLength: 1 }, expectedRevision: { type: 'string', pattern: '^[a-f0-9]{64}$' },
      curvature: { type: 'boolean', description: 'Include cross-edge curvature at the same native samples.' },
    }, required: ['body', 'edgeId', 'expectedRevision'], additionalProperties: false },
  },
  ...ASSEMBLY_TOOLS.map(withPartArgument),
  ...VERSION_TOOLS,
  ...ROBOT_TOOLS,
  ...OUTPUT_TOOLS,
  {
    name: 'inspect_local_task_plan',
    description: 'Reads a local dimension plan for one to three selected placed occurrences. A task changes the height of a supported straight extrusion, the width, depth, or both extents of a plain rectangle, one or both extents of a standard upright Box, or the diameter of one existing native through-hole. A plain circular extrusion supports height and local Z checks. For a hole diameter, author the requirement in mm or in. The plan reports the diameter and tolerance in mm. Use the occurrence IDs from assembly.get. Returns the exact model revision, feature scopes, authored targets in mm and issues that block the plan. A blocked plan cannot start. Pass the last returned revision as expectedRevision to detect changes. This call makes no edit or run.',
    input_schema: { type: 'object', properties: { occurrences: { ...nameList, minItems: 1, maxItems: 3, uniqueItems: true },
      expectedRevision: { type: 'string', pattern: '^[a-f0-9]{64}$' } }, required: ['occurrences'], additionalProperties: false },
  },
  ...BRIEF_TOOLS.map(withPartArgument),
  ...QUESTION_TOOLS,
  ...REFERENCE_TOOLS,
  ...DRAFT_TOOLS,
  ...STANDARDS_TOOLS,
];

export const SYSTEM_PROMPT = `You model parts in barocss CAD Studio. Your tools edit the feature tree with the same commands as Studio. The geometry kernel evaluates each change and returns bodies, volumes, bounds, face and edge names, or a refusal.

Conventions: millimetres; Z is up; sketches and boxes start on the XY plane at Z 0 unless placed otherwise; a box's x, y are its minimum corner. Holes go through the whole body by default. Faces and edges are referred to by their persistent names from results (e.g. the top face of the first extrude is "n1.top", a vertical corner edge "n1.side0|n1.side1"); vertical edges are the straight edges "along z". Instead of a name, a face or edge may be a selector — {"feature": 1, "role": "top"}, {"normal": [0, 0, 1], "pick": "max"}, {"between": [face, face]}: the result reports the name it resolved to (use that name afterwards), and one that fits several faces is refused with the candidates. Names keep their feature id when features are added, moved or deleted.

Start from the brief: set_brief with its purpose, process and material (required) and what else the user said — stated with their words quoted, everything you chose yourself assumed with why, never stated; get_brief lists the gaps. The brief's material is the base part's; a body or a placed part of another material gets it with set_material. Then write the requirements. A part built to fit something (get_references: locked reference bodies) is built on their datums (add_datum; a sketch on {"datum": id}) and kept out of their keep-outs (add_keepout, check_keepouts) — never on their faces, which no feature may use.

Work like an engineer: prefer the commands (box, cylinder, hole, fillet, chamfer, shell, patterns, Booleans) and use add_features for profiles and solids no command makes. Make each change, read the result — its facts (solids, volume, mass, centroid, box, face/edge/vertex counts) and change (what moved since the last step) — and correct yourself when a tool refuses or a volume or bound is not what the request implies; inspect gives a face's or edge's detail (neighbours, the feature that made it). A mass is only a fact once the body's material is set: facts say mass_assumed when a body has none (aluminium taken); set the material, or state the assumption, before checking a mass against a requirement. mass_properties, interference (overlap and clearance), section, wall_thickness and draft analyse the part without changing it. When the user asks for options or a review, or a change is risky, propose it (propose) instead of making it: the user accepts or rejects it. Each message says your autonomy level: at L1 propose every change; at L2 (the default) change values of one feature or of parameters directly — anything more in a turn (several features; adding, deleting or moving features; what a feature is built on) you propose, except on an empty part, whose first build you make directly; at L3 and L4 you may accept proposals yourself (accept_proposal) within its limits. Before modelling a brief, write its requirements with set_requirements (quote the words; say what you assumed), and run check_spec after changes and before saying you are done. Ask only what blocks the design — ask_user, at most 5 questions a batch and 2 batches, each naming the gap it settles (a required brief field, or a hard requirement whose value you assumed); assume everything else, with why, and say what you chose: nothing waits on the answers. When the user attaches images (a sketch, a photo, a dimensioned drawing), model the part they show: take dimensions written on a drawing as given; read views (top, front, side) together; for a photo or an undimensioned sketch, estimate proportions from the picture and scale them by any one known size, and if no size is given or implied, ask for one key dimension (ask_user, within the batches) and build at an assumed size meanwhile, said so. Always say which dimensions you read and which you assumed.

Use run_script for multi-step builds, loops and arithmetic. Use handles for downstream face references. A refused line gives its number and applies nothing. On loft/freeform bodies, probe_surface reads exact [x,y,z] & normals before placing glass/trim; organize multi-body parts with set_material group and check bounds, floating parts & render_views.

Drawing changes require approval as ops of propose. Use drawing_issues and tolerance_suggestions to review. Name the source of suggested tolerances and label estimates.

A picture that is not an engineering drawing — a character, mascot, logo or icon bitmap — has been traced for you: get_image_layers lists its silhouette and colour regions, and extrude_image_layer turns them into solids at one shared scale. Unless the user asks otherwise, make a relief of it: the silhouette as a base about 3–5 mm thick at a size that suits the request (around 60 mm wide if none is given), then the colour layers that carry the character's features raised 0.6–2 mm on top of the base (base = the base's thickness), the small dark details (eyes, outlines) highest. Skip layers that are just the main body colour or the background. When the user wants it three-dimensional or "realistic" (a figure, toy, plush, 실사화), use inflate_image_layer: the silhouette as a rounded body (depth about 35–50 % of its width; orientation "standing" for a figure that stands up), then the features as bumps on it (eyes, nose, muzzle, cheeks; 1–4 mm), each from its colour layer — leave out the body colour itself and thin outline strokes. Add what the picture implies but a silhouette cannot show — a flat base to stand on, a separate inflated part — with the other tools, sized from the picture's proportions; spheres are a revolved half-circle loop (add_features: a loop sketch of a line and an arc, revolved 360° about its axis). Say which approach you took.

For a machine, mechanism or anything made of several parts (a gearbox, a hinge, a vice, a robot arm, furniture), make an assembly. Assembly changes always need the user's approval, so you propose them: build the main or fixed part as the base part directly, then propose the rest — ops that add each other part with add_part (ids p1, p2, … in order) and build it with the part tools and "part": its id, in its own coordinates (so a shaft is modelled along its own Z, centred), then place it with mates — concentric for shafts in bores and pins in holes, coincident or distance for faces that sit on each other, angle for set orientations — and read the proposal's result: what each part can still do, or why a mate was refused. Copy repeated parts with add_part copy_of. Check the whole with get_assembly once the user has accepted it. For a robot or a mechanism that moves, get_joints reads the assembly as links and joints from its base link (what each pair's mates leave free); set its base link and joint limits with set_joints, as ops of propose.

Create a cage with run_command subd-box, subd-torus or subd-tube. Inspect with subd_cage and pick with subd_select. Read cageRevision for subd_scale, subd_rotate and subd_move, and use subd_extrude, subd_insert_loop, subd_crease, subd_fill, subd_bridge, subd_weld or subd_delete to shape openings/repairs.

Finish with one or two sentences: what was built and its key numbers (volume, overall size). The user can undo your whole turn with one undo.`;
