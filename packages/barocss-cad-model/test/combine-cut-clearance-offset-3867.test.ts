import assert from 'node:assert/strict';
import test from 'node:test';
import { editFields } from '../src/app/editFields';
import { createDefaultCadCommandRegistry } from '../src/commands/commandRegistry';
import { exportDocumentToCommandScript, runCommandScript } from '../src/commands/commandScript';
import { emptyDoc } from '../src/doc';
import { withNode } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import type { StudioDoc } from '../src/doc/types';
import { evaluateDoc } from '../src/engine/evaluate';
import { DifferenceNodeSchema } from '../src/schema/nodes';

function makeBlockAndSliderDoc() {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-15, -15], max: [15, 15] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 20 });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-5, -5], max: [5, 5] });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, from: 10, height: 14 });
  return doc;
}

test('#3867 cad-model difference node supports clearance offset, offsetFaces, offsetEdges, keepTool, schema, labels, editFields, and commands', () => {
  const base = makeBlockAndSliderDoc();

  // 1. Positive clearance +0.2 mm with keepTool: true
  const clrDoc = withNode(base, {
    kind: 'difference',
    parent: { node: 1, side: 'solid' },
    tool: { node: 3, side: 'solid' },
    keepTool: true,
    offset: 0.2,
  });
  const cutIdx = clrDoc.nodes.length - 1;
  assert.equal(DifferenceNodeSchema.safeParse(clrDoc.nodes[cutIdx]).success, true);
  assert.equal(featureLabel(clrDoc.nodes[cutIdx], cutIdx, clrDoc.nodes), 'Subtract (keep tool) (+0.2 mm)');

  const ev = evaluateDoc(clrDoc, 1);
  assert.ok(ev.ok, ev.ok ? '' : JSON.stringify(ev.error));
  assert.equal(ev.bodies.length, 2, 'keepTool: true preserves untouched slider alongside cut block');
  for (const b of ev.bodies) {
    assert.ok(typeof b.volume === 'number' && Number.isFinite(b.volume));
    assert.ok(b.mesh.positions.length > 0);
  }
  const vols = ev.bodies.map(b => b.volume!).sort((a, b) => a - b);
  // Slider untouched: 10 * 10 * 14 = 1400 mm³
  assert.ok(Math.abs(vols[0] - 1400) < 1e-2, `kept slider must remain 1400 mm³, got ${vols[0]}`);
  // Cut block: 30 * 30 * 20 - 10.4 * 10.4 * 10.2
  const expectedCutVol = 30 * 30 * 20 - 10.4 * 10.4 * 10.2;
  assert.ok(Math.abs(vols[1] - expectedCutVol) < 1e-2, `expected cut vol ${expectedCutVol}, got ${vols[1]}`);

  // 2. Inspector editFields exposes Clearance offset and mutates to -0.05 mm press-fit cleanly
  const fields = editFields(clrDoc.nodes, cutIdx, { doc: clrDoc });
  const offsetField = fields.find(f => f.key === 'offset' && f.kind === 'number');
  assert.ok(offsetField && offsetField.kind === 'number', 'expected Clearance offset Inspector number field');
  assert.equal(offsetField.get(clrDoc.nodes), 0.2);

  const pressNodes = offsetField.set(clrDoc.nodes, -0.05);
  const pressEv = evaluateDoc({ ...clrDoc, nodes: pressNodes }, 1);
  assert.ok(pressEv.ok, pressEv.ok ? '' : JSON.stringify(pressEv.error));
  const pressVols = pressEv.bodies.map(b => b.volume!).sort((a, b) => a - b);
  assert.ok(Math.abs(pressVols[0] - 1400) < 1e-2, 'kept slider remains 1400 mm³ under negative offset');
  const expectedPressVol = 30 * 30 * 20 - 9.9 * 9.9 * 9.95;
  assert.ok(Math.abs(pressVols[1] - expectedPressVol) < 1e-2);

  // 3. CommandRegistry `boolean` command + commandScript round-trip with offsetEdges: 'round'
  const reg = createDefaultCadCommandRegistry();
  const cmdRes = reg.execute({ doc: base }, 'boolean', {
    operation: 'difference',
    targetNode: 1,
    toolNode: 3,
    keepTool: true,
    offset: 0.4,
    offsetEdges: 'round',
    roundRadius: 0.4,
  });
  assert.equal(cmdRes.ok, true, cmdRes.ok ? '' : JSON.stringify(cmdRes));
  const cmdDoc = cmdRes.doc!;
  const cmdCutIdx = cmdDoc.nodes.length - 1;
  assert.equal(featureLabel(cmdDoc.nodes[cmdCutIdx], cmdCutIdx, cmdDoc.nodes), 'Subtract (keep tool) (+0.4 mm · round)');

  const exported = exportDocumentToCommandScript(cmdDoc);
  const boolCmd = exported.script.commands.find(c => c.id === 'boolean');
  assert.ok(boolCmd);
  assert.equal(boolCmd.params?.offset, 0.4);
  assert.equal(boolCmd.params?.offsetEdges, 'round');
  assert.equal(boolCmd.params?.roundRadius, 0.4);

  const cmdEv = evaluateDoc(cmdDoc, 1);
  assert.ok(cmdEv.ok, cmdEv.ok ? '' : JSON.stringify(cmdEv.error));
  assert.equal(cmdEv.bodies.length, 2);
  for (const b of cmdEv.bodies) {
    assert.ok(typeof b.volume === 'number' && b.volume > 0);
  }

  // 4. Excessive negative offset (-6 mm on 10x10 slider) fails atomically with structured error
  const collapsedDoc = withNode(base, {
    kind: 'difference',
    parent: { node: 1, side: 'solid' },
    tool: { node: 3, side: 'solid' },
    offset: -6,
  });
  const collapsedEv = evaluateDoc(collapsedDoc, 1);
  assert.equal(collapsedEv.ok, false, 'excessive negative offset collapsing tool must be refused');
  if (!collapsedEv.ok) {
    assert.equal(collapsedEv.error.diagnostic?.diagnosticCode, 'COMBINE_OFFSET_TOOL_COLLAPSED');
  }
});

test('#3971: exportDocumentToCommandScript resolves parameterized offset/roundRadius and remaps facesToOffset across skipped nodes', () => {
  // Document with a preceding suppressed sketch node (n0 skipped during export, shifting subsequent IDs!)
  let doc: StudioDoc = { ...emptyDoc(), parameters: { gap: 0.4, rad: 0.5 } };
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [5, 5], suppressed: true }); // node 0 (skipped)
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] });                 // node 1 -> exported n0
  doc = withNode(doc, { kind: 'extrude', sketch: 1, height: 10 });                                           // node 2 -> exported n1
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [15, 15], max: [25, 25] });               // node 3 -> exported n2
  doc = withNode(doc, { kind: 'extrude', sketch: 3, height: 10 });                                           // node 4 -> exported n3
  doc = withNode(doc, {
    kind: 'difference',
    parent: { node: 2, side: 'solid' },
    tool: { node: 4, side: 'solid' },
    offset: { parameter: 'gap' },
    offsetFaces: 'selected',
    facesToOffset: ['n4.side0'],
    offsetEdges: 'round',
    roundRadius: { expr: 'rad * 1' },
  });

  const exported = exportDocumentToCommandScript(doc);
  const diffStep = exported.script.commands.find(c => c.id === 'boolean' && c.params.operation === 'difference');
  assert.ok(diffStep, 'expected exported difference boolean command');
  assert.equal(diffStep.params.offset, 0.4, 'parameterized offset must be resolved and exported');
  assert.equal(diffStep.params.roundRadius, 0.5, 'expression roundRadius must be resolved and exported');
  assert.deepEqual(diffStep.params.facesToOffset, ['n3.side0'], 'facesToOffset must remap n4.side0 -> n3.side0 after skipped n0');

  const replayed = runCommandScript(exported.script);
  assert.equal(replayed.ok, true, JSON.stringify(replayed.refusal));
});
