import test from 'node:test';
import { twoViewAssignments, twoViewTrace } from './fixtures/two-view-reference';
import assert from 'node:assert/strict';
import { evaluatePart } from '../src/engine/evaluate';
import { emptyDoc, rectanglePart, starterDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { withLook } from '../src/app/bodies';
import { bomView, deriveBom } from '../src/team/assembly';
import { draftBaseline, moveBaseline } from '../src/team/baseline';
import { userToken } from '../src/team/ecr';
import { boxCage } from '../src/app/primitives';
import { dispatchTool, TOOLS, type ChatState } from '../src/chat/tools';
import { annotationsOf, breakingChanges, outputSchemaOf, validate, type ContractEntry, type JsonSchema } from '../src/chat/contract';
import { withSampleRows } from './person-file';
import { stackStock, stackTerms } from './helpers/drawing-stack';
import { savedApprovalFixture } from './helpers/saved-approval';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readStudioDoc } from '../src/engine/migrate';
import { pivotFaceCommand } from '../src/app/pivotFaceCommand';

// A5.1 (O9): the tool layer's contract. Every handler classified; the breaking-change rules (the v2 list is frozen by
// them in tools-v2.json, toolset.test.ts); every read handler's result matching its output schema; the MCP server
// listing the v2 tools and returning them. (O105: the handlers' own list, v1, and its tools-v1.json are gone.)

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);

test('every handler is classified, nothing reaches outside the document, read handlers change nothing', () => {
  for (const t of TOOLS) {
    const a = annotationsOf(t.name);
    assert.equal(a.openWorldHint, false, t.name);
    if (a.readOnlyHint) assert.ok(!a.destructiveHint && a.idempotentHint, t.name);
  }
  assert.throws(() => annotationsOf('a_new_tool'), /does not classify/);
  // The read tools are exactly those the dispatcher never reports as changing the document (spot-checked by running them below).
  assert.deepEqual(TOOLS.filter(t => annotationsOf(t.name).readOnlyHint && !outputSchemaOf(t.name)).map(t => t.name), ['get_image_layers'], 'a read tool without a fixed result shape');
});

test('query edit fields resolves parameter values without evaluating or changing the model', async () => {
  const doc = rectanglePart(15, 8, 10);
  const extrusion = doc.nodes[1];
  assert.ok(extrusion.kind === 'extrude');
  doc.nodes[1] = { ...extrusion, height: { parameter: 'edit_feature' } };
  doc.parameters.edit_feature = 10;
  const state: ChatState = { doc, bodies: [] };
  const cannotEvaluate = async () => assert.fail('Reading edit fields must not evaluate a draft');
  const read = await dispatchTool(state, 'query', { action: 'edit_fields', index: 1 }, cannotEvaluate);
  assert.ok(!read.isError && !read.changed, read.content);
  assert.equal(read.state.doc, doc);
  const result = JSON.parse(read.content);
  assert.deepEqual(validate(outputSchemaOf('list_feature_edit_fields')!, result), []);
  assert.equal(result.id, 'n1');
  assert.deepEqual(result.fields.find((field: { key: string }) => field.key === 'h'),
    { key: 'h', label: 'Distance', kind: 'number', value: 10, unit: 'mm', parameter: 'edit_feature' });
  for (const index of [-1, 1.5, '1', 2]) {
    const bad = await dispatchTool(state, 'query', { action: 'edit_fields', index }, cannotEvaluate);
    assert.ok(bad.isError && !bad.changed);
    assert.equal(bad.state.doc, doc);
    assert.equal(JSON.parse(bad.content).code, 'EDIT_FIELDS_INDEX');
  }
});

test('query edit fields offers the original Pivot face hinges and pins the exact replacement to that revision', async () => {
  const stock = rectanglePart(40, 20, 12), built = evaluateDoc(stock, 1);
  assert.ok(built.ok);
  const [body] = built.bodies, face = 'n1.side0', upper = 'n1.side0|n1.top', lower = 'n1.bottom|n1.side0';
  const faceIndex = body.mesh.faces.findIndex(member => member.nativePlaneName === face);
  const edgeIndex = body.mesh.edges.findIndex(member => member.names.includes(upper));
  const doc = pivotFaceCommand.build!({ doc: stock, bodies: built.bodies, selection: {
    faces: [{ body: 0, face: faceIndex }], edges: [{ body: 0, edge: edgeIndex }], bodies: [],
  } }, { deg: 12 });
  const accepted = evaluateDoc(doc, 2);
  assert.ok(accepted.ok);
  const state: ChatState = { doc, bodies: accepted.bodies };
  const discovery = { action: 'edit_fields', index: 2 };
  const read = await dispatchTool(state, 'query', discovery, evaluate);
  assert.ok(!read.isError && !read.changed && read.state.doc === doc, read.content);
  const detail = JSON.parse(read.content);
  assert.deepEqual(validate(outputSchemaOf('list_feature_edit_fields')!, detail), []);
  const choice = detail.fields.find((field: { key: string }) => field.key === 'hingeEdge');
  assert.deepEqual([choice.kind, choice.value, choice.options.length], ['choice', upper, 4]);
  const nonadjacent = 'n1.side2|n1.top';
  assert.ok(!choice.options.some((option: { value: string }) => option.value === nonadjacent));
  const args = { action: 'edit', index: 2, expectedRevision: detail.revision, values: { hingeEdge: lower } };
  const refusal = await dispatchTool(state, 'features', { ...args, values: { hingeEdge: nonadjacent } }, evaluate);
  assert.ok(refusal.isError && !refusal.changed && refusal.state.doc === doc, refusal.content);
  assert.equal(JSON.parse(refusal.content).code, 'BAD_REFERENCE');
  const result = await dispatchTool(state, 'features', args, evaluate);
  assert.ok(!result.isError && result.changed, result.content);
  const pivot = result.state.doc.nodes[2];
  assert.ok(pivot.kind === 'draft');
  assert.deepEqual([pivot.faces, pivot.hingeEdge, pivot.pull, pivot.angle], [[face], lower, 'z', 12]);
  assert.deepEqual(Object.keys(pivot.sigs ?? {}).sort(), [face, lower].sort());
});

test('the breaking-change rules: removals and narrowing break, additions do not', () => {
  const base: ContractEntry[] = [{ name: 't', annotations: { title: 'T', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, input: { type: 'object', properties: { a: { type: 'string', enum: ['x', 'y'] } }, required: [] }, output: { type: 'object', properties: { r: { type: 'number' } }, required: ['r'] } }];
  const edit = (f: (e: ContractEntry) => void) => { const c = JSON.parse(JSON.stringify(base)); f(c[0]); return breakingChanges(base, c); };
  assert.deepEqual(breakingChanges(base, []), ['t: removed']);
  assert.match(edit(e => { (e.input as JsonSchema).properties!.a.enum = ['x']; }).join(), /enum narrowed/);
  assert.match(edit(e => { (e.input as JsonSchema).required = ['a']; }).join(), /newly required/);
  assert.match(edit(e => { delete (e.input as JsonSchema).properties!.a; }).join(), /a: removed/);
  assert.match(edit(e => { (e.output as JsonSchema).required = []; }).join(), /no longer required/);
  assert.match(edit(e => { e.annotations.readOnlyHint = false; }).join(), /no longer read only/);
  assert.deepEqual(edit(e => { (e.input as JsonSchema).properties!.b = { type: 'number' }; (e.input as JsonSchema).properties!.a.enum!.push('z'); (e.output as JsonSchema).properties!.q = { type: 'string' }; }), [], 'additions are compatible');
});

test('every read tool’s result matches its output schema and changes nothing', async () => {
  // (O7: standards_lookup's fastener table is the loaded sizes: the sample rows, loaded as the person loads them.)
  let doc: StudioDoc = withSampleRows({ ...starterDoc(), requirements: [{ id: 'R1', source: '64 long', hard: true, check: { op: '==', query: { fn: 'bbox', axis: 'x' }, value: 64, tol: 0.1 } }] } as StudioDoc);
  const r = await evaluate(doc); assert.ok(r.ok);
  let s: ChatState = { doc, bodies: r.bodies };
  const calls: [string, object][] = [['get_part_summary', {}], ['list_feature_edit_fields', { index: 1 }], ['measure', { a: 'n1.top' }], ['measure', { a: 'n1.top', b: 'n1.bottom' }], ['mass_properties', {}], ['rebuild_report', {}], ['interference', {}], ['section', { axis: 'z', at: 4 }], ['probe_surface', { x: 10, y: 10, dir: '-z' }], ['wall_thickness', {}], ['draft', {}], ['check_stability', {}], ['simulate_drop_settle', { dropHeightMm: 10, durationSec: 1.5 }], ['check_motion_clearance', { to: {} }], ['check_spec', {}], ['diff', {}], ['list_proposals', {}], ['inspect', { faces: ['n1.top'] }], ['select', { faces: ['n1.top'] }], ['checkpoint', { name: 'a' }], ['make_version', { name: 'v1' }], ['make_branch', { name: 'b' }], ['list_versions', {}], ['compare_versions', {}], ['drawing_issues', {}], ['tolerance_suggestions', {}], ['get_assembly', {}], ['list_library', {}], ['check_printability', {}], ['render_views', {}], ['get_joints', {}], ['forward_kinematics', {}], ['link_inertia', {}], ['export_urdf', {}], ['export_mjcf', {}], ['sweep_path', { to: {} }], ['gravity_torques', {}], ['motion_torques', { to: {}, profile: 'trapezoid' }], ['size_actuators', { to: {}, profile: 'trapezoid' }], ['get_brief', {}], ['get_references', {}], ['get_drafts', {}], ['standards_lookup', {}], ['standards_lookup', { table: 'fasteners-metric-coarse', row: 'M6', field: 'tap' }]];
  const seen = new Set<string>();
  const photoName = 'measure_photo_pair', front = twoViewTrace('front'), side = twoViewTrace('side'), mismatch = twoViewTrace('side', 100);
  const photoState = { ...s, images: [front, side, mismatch] }, photos = { frontImage: 1, sideImage: 2, ...twoViewAssignments(front, side) };
  const measured = await dispatchTool(photoState, photoName, photos, evaluate);
  assert.ok(!measured.isError && !measured.changed, measured.content);
  assert.equal(measured.state.doc, doc);
  const result = JSON.parse(measured.content);
  assert.deepEqual(validate(outputSchemaOf(photoName)!, result), []);
  assert.deepEqual(result.parts.map((part: { name: string }) => part.name), ['Ring head', 'Handle', 'Filter cap', 'Button']);
  assert.equal(result.parts[0].widthMM, 84);
  for (const [i, [width, depth]] of [[84, 54], [22, 20], [26, 24], [8, 8]].entries()) {
    assert.ok(Math.abs(result.parts[i].widthMM - width) < .5);
    assert.ok(Math.abs(result.parts[i].depthMM - depth) < .5);
  }
  for (const [args, code] of [[{ ...photos, frontImage: 2, sideImage: 1 }, 'PHOTO_PAIR_REFERENCE'],
    [{ ...photos, sideImage: 3 }, 'PHOTO_PAIR_ALIGNMENT'],
    [{ ...photos, reference: { ...photos.reference, diameterMM: 0 } }, 'PHOTO_PAIR_INPUT']] as const) {
    const rejected = await dispatchTool(photoState, photoName, args, evaluate);
    assert.equal(JSON.parse(rejected.content).code, code);
    assert.ok(rejected.isError && !rejected.changed);
    assert.equal(rejected.state.doc, doc);
  }
  seen.add(photoName);
  for (const [name, args] of calls) {
    const out = await dispatchTool(s, name, args, evaluate);
    assert.ok(!out.isError, `${name}: ${out.content.slice(0, 200)}`);
    assert.equal(out.changed, false, `${name} changes nothing`); assert.equal(out.state.doc, s.doc, `${name}: the document as it was`);
    assert.deepEqual(validate(outputSchemaOf(name)!, JSON.parse(out.content)), [], name);
    if (name === 'checkpoint' || name === 'make_version' || name === 'make_branch') s = out.state;
    seen.add(name);
  }
  doc = withNode(starterDoc(), { kind: 'subd', cage: boxCage(20, 20, 20, 1, [0, 0, 0]) } as never);
  const r2 = await evaluate(doc); assert.ok(r2.ok);
  for (const [name, args] of [['subd_cage', { index: 3 }], ['subd_select', { index: 3, what: 'faces', normal: [0, 0, 1] }]] as const) {
    const out = await dispatchTool({ doc, bodies: r2.bodies }, name, args, evaluate);
    assert.ok(!out.isError, out.content); assert.deepEqual(validate(outputSchemaOf(name)!, JSON.parse(out.content)), [], name); seen.add(name);
  }
  // (A frame's cut list, FR4a: on a two-member frame.)
  const fr = withNode(starterDoc(), { kind: 'frame', points: [[0, 0, 0], [300, 0, 0], [300, 200, 0]], segments: [[0, 1], [1, 2]], section: { kind: 'rect-tube', width: 40, height: 40, wall: 3, outerRadius: 0 }, corners: { default: 'mitre' } } as never);
  const r3 = await evaluate(fr); assert.ok(r3.ok);
  const cl = await dispatchTool({ doc: fr, bodies: r3.bodies }, 'cut_list', {}, evaluate);
  assert.ok(!cl.isError && !cl.changed, cl.content); assert.deepEqual(validate(outputSchemaOf('cut_list')!, JSON.parse(cl.content)), [], 'cut_list'); seen.add('cut_list');
  // (Its welds, FRd1: the L's one mitre.)
  const wl = await dispatchTool({ doc: fr, bodies: r3.bodies }, 'weld_list', {}, evaluate);
  assert.ok(!wl.isError && !wl.changed, wl.content); assert.deepEqual(validate(outputSchemaOf('weld_list')!, JSON.parse(wl.content)), [], 'weld_list'); seen.add('weld_list');
  // (A hole–shaft fit, D155: two classes at a size from a test table.)
  const fitted = { ...fr, fits: { version: 1 as const, tables: [{ id: 't', rows: [{ class: 'H7', over: 10, upTo: 18, upper: 0.018, lower: 0, estimate: true }, { class: 'g6', over: 10, upTo: 18, upper: -0.006, lower: -0.017, estimate: true }] }] } };
  const fc = await dispatchTool({ doc: fitted, bodies: r3.bodies }, 'fit_clearance', { hole_class: 'H7', shaft_class: 'g6', size: 12 }, evaluate);
  assert.ok(!fc.isError && !fc.changed, fc.content); assert.deepEqual(validate(outputSchemaOf('fit_clearance')!, JSON.parse(fc.content)), [], 'fit_clearance'); seen.add('fit_clearance');
  const drawing: ChatState = { doc: stackStock(), bodies: [] };
  const discovery = await dispatchTool(drawing, 'drawing', { action: 'dimensions' }, evaluate);
  assert.ok(!discovery.isError && !discovery.changed, discovery.content);
  assert.equal(discovery.state.doc, drawing.doc);
  const discovered = JSON.parse(discovery.content);
  const stack = await dispatchTool(drawing, 'drawing', { action: 'stack', expectedRevision: discovered.revision, terms: stackTerms }, evaluate);
  assert.ok(!stack.isError && !stack.changed, stack.content);
  assert.equal(stack.state.doc, drawing.doc);
  for (const [name, result] of [['get_drawing_dimensions', discovered], ['calculate_drawing_tolerance_stack', JSON.parse(stack.content)]]) {
    assert.deepEqual(validate(outputSchemaOf(name)!, result), [], name);
    seen.add(name);
  }
  const jointState: ChatState = { doc: rectanglePart(30, 12, 20), bodies: [] };
  const joints = await dispatchTool(jointState, 'query', { action: 'native_joints', body: 'b1' }, evaluate);
  assert.ok(!joints.isError && !joints.changed, joints.content);
  const listed = JSON.parse(joints.content);
  const angles = await dispatchTool(jointState, 'query', {
    action: 'edge_continuity', body: 'b1', expectedRevision: listed.revision, edgeId: listed.edges[0].id,
  }, evaluate);
  assert.ok(!angles.isError && !angles.changed, angles.content);
  const curvature = await dispatchTool(jointState, 'query', {
    action: 'edge_curvature', body: 'b1', expectedRevision: listed.revision, edgeId: listed.edges[0].id,
  }, evaluate);
  assert.ok(!curvature.isError && !curvature.changed, curvature.content);
  assert.equal(curvature.state.doc, jointState.doc);
  for (const [name, result] of [['list_native_joints', listed], ['measure_edge_continuity', JSON.parse(angles.content)],
    ['measure_edge_curvature', JSON.parse(curvature.content)]]) {
    assert.deepEqual(validate(outputSchemaOf(name)!, result), [], name);
    seen.add(name);
  }
  // Every read tool with an output schema was run here.
  // (A keep-out to check, A6.3.)
  const withK = await dispatchTool(s, 'add_keepout', { box: { frame: { origin: [100, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }, size: [5, 5, 5] } }, evaluate);
  assert.ok(!withK.isError, withK.content);
  const kc = await dispatchTool(withK.state, 'check_keepouts', {}, evaluate);
  assert.ok(!kc.isError && !kc.changed, kc.content); assert.deepEqual(validate(outputSchemaOf('check_keepouts')!, JSON.parse(kc.content)), [], 'check_keepouts'); seen.add('check_keepouts');
  // (The output tools, through the dispatcher: a plate, a placed part on the document's stock, an approved baseline.)
  const evalDoc = async (d: StudioDoc) => evaluateDoc(d, 1), plate = rectanglePart(20, 15, 4);
  const stocked: StudioDoc = { ...emptyDoc(), machining: { version: 1, stock: [{ id: 'shop', kind: 'block', size: [30, 25, 10], source: 'a test stock' }] }, instances: [{ id: 'p1', name: 'plate', doc: plate, position: [0, 0, 0], rotation: [0, 0, 0], grounded: true }] };
  const checked: StudioDoc = { ...plate, requirements: [{ id: 'height', source: '4 mm high', hard: true, check: { query: { fn: 'bbox', axis: 'z' }, op: '==', value: 4 } }] };
  const pe = await evalDoc(plate); assert.ok(pe.ok);
  const looked = withLook(plate, pe.bodies[0], { material: 'al6061' }), view = await bomView(looked, evalDoc), draft = draftBaseline(looked, deriveBom(view), view);
  const review = await moveBaseline(draft.doc, draft.baseline.id, 'review', userToken('test'));
  const approved = (await moveBaseline(review.doc, draft.baseline.id, 'approved', userToken('test'), evalDoc)).doc;
  for (const [name, d, args] of [['output_bom', plate, {}], ['output_requirement_evidence', checked, {}], ['inspect_local_task_plan', plate, { occurrences: ['p1', 'p2'] }], ['output_purchase_csv', plate, { withMade: true }], ['output_clearance', plate, {}], ['output_print_layers', plate, { layerHeight: 1 }], ['output_cam_package', stocked, { part: 'p1' }], ['output_bundle', approved, {}]] as [string, StudioDoc, object][]) {
    const out = await dispatchTool({ doc: d, bodies: [] }, name, args, evalDoc);
    assert.ok(!out.isError && !out.changed, `${name}: ${out.content.slice(0, 200)}`); assert.equal(out.state.doc, d, `${name}: the document as it was`);
    assert.deepEqual(validate(outputSchemaOf(name)!, JSON.parse(out.content)), [], name); seen.add(name);
  }
  const savedApproval = await savedApprovalFixture();
  const approvalName = 'approved_requirement_evidence';
  const saved = await dispatchTool(savedApproval.state, 'history', savedApproval.args, evalDoc);
  assert.ok(!saved.isError && !saved.changed, saved.content);
  assert.equal(saved.state.doc, savedApproval.state.doc);
  assert.equal(saved.state.versions, savedApproval.state.versions);
  assert.deepEqual(validate(outputSchemaOf(approvalName)!, JSON.parse(saved.content)), []);
  seen.add(approvalName);
  // (The robot's movement, RS3 b: the sample 2R arm and its stored motion.)
  const arm = readStudioDoc(readFileSync(resolve(import.meta.dirname, '..', 'samples/robots/arm-2r.bcad'), 'utf8')); assert.ok('doc' in arm);
  const ae = await evaluate(arm.doc); assert.ok(ae.ok);
  for (const [name, args] of [['set_pose', { values: { 'base~a': 30 } }], ['check_path', { motion: 'wave' }], ['play_motion', { motion: 'wave', samples: 3 }]] as const) {
    const out = await dispatchTool({ doc: arm.doc, bodies: ae.bodies }, name, args, evaluate);
    assert.ok(!out.isError && !out.changed, `${name}: ${out.content.slice(0, 200)}`); assert.deepEqual(validate(outputSchemaOf(name)!, JSON.parse(out.content)), [], name); seen.add(name);
  }
  assert.deepEqual(TOOLS.filter(t => outputSchemaOf(t.name) && !seen.has(t.name)).map(t => t.name), []);
});


test('O7 refusals, typed: [FASTENER_SIZE_ROW] for a tapped hole or a fastener with no size row loaded', async () => {
  const plate = rectanglePart(40, 30, 10), pe = evaluateDoc(plate, 1); assert.ok(pe.ok);
  const s: ChatState = { doc: plate, bodies: pe.bodies };
  const tapped = { command: 'hole', values: { type: 'tapped', thread: 'M6', tend: 'blind', depth: 8, x: 20, y: 15 }, faces: ['n1.top'] };
  const fastener = { command: 'fastener', values: { kind: 'hex-bolt', size: 'M6', length: '20', x: 0, y: 0, z: 10 } };
  for (const args of [tapped, fastener]) {
    const r = await dispatchTool(s, 'run_command', args, evaluate);
    assert.ok(r.isError && !r.changed, `${args.command}: ${r.content}`); assert.match(JSON.parse(r.content).error, /\[FASTENER_SIZE_ROW\] /, args.command);
  }
  // (With the sizes loaded by the person, both are made.)
  const sized = withSampleRows(plate);
  for (const args of [tapped, fastener]) { const r = await dispatchTool({ doc: sized, bodies: pe.bodies }, 'run_command', args, evaluate); assert.ok(!r.isError, `${args.command}: ${r.content}`); }
});
