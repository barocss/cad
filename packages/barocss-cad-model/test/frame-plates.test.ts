import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc } from '../src/engine/evaluate';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { commands, type Ctx } from '../src/app/commands';
import { elementLines } from '../src/engine/elements';
import { bomPanelDataOf, purchaseCsv } from '../src/bom/bom';
import { checkBom } from '../src/team/assembly';
import { weldList, weldListTable } from '../src/frames/welds';
import { partCutList, cutListTable } from '../src/app/cutList';
import { withLook } from '../src/app/bodies';
import { massProperties } from '../src/analysis/analysis';
import { dispatchTool } from '../src/chat/tools';
import { outputSchemaOf, validate } from '../src/chat/contract';

// FRk1 (D165) on the outer lane's side: a frame's gusset and end cap are made plates — elements with their sizes, BOM
// lines of their own (thickness, area, volume, material; merged over copies), out of the made-elements list — and their
// seams are weld joints (`<plate>.<member>`): the gusset's two, 105 and 85 on the mitred L's members, the cap's round
// its member's free end, sizes estimated as the thinner of plate and wall.
const gusset = commands.find(c => c.id === 'gusset')!, cap = commands.find(c => c.id === 'end-cap')!;
const SHARP = { kind: 'rect-tube' as const, width: 40, height: 40, wall: 3, outerRadius: 0 };
const L = (): StudioDoc => withNode(emptyDoc(), { kind: 'frame', points: [[600, 0, 0], [0, 0, 0], [0, 0, 600]], segments: [[0, 1], [1, 2]], section: SHARP, corners: { default: 'mitre' } });
const evaluated = (doc: StudioDoc) => { const r = evaluateDoc(doc, 1); assert.ok(r.ok, r.ok ? '' : r.error.detail); return r; };
const ctxOf = (doc: StudioDoc, bodies: number[]): Ctx => ({ doc, bodies: evaluated(doc).bodies, selection: { bodies, faces: [], edges: [] } });
function part(): StudioDoc {
  let doc = L();
  doc = gusset.build!(ctxOf(doc, [0, 1]), { ...gusset.defaults!(ctxOf(doc, [0, 1])), l1: 120, clip: 15 });
  return cap.build!(ctxOf(doc, [0]), { end: 'start', fit: 'over', t: 4 });
}

test('FRk1 plates as elements and BOM lines: the gusset (5 thick, 5887.5 mm²) and the end cap (4 thick, 1600 mm²) — sizes in the element lines, plate lines of their own (made), checked; two copies merged ×2; not among the made elements', () => {
  const doc = part(), bodies = evaluated(doc).bodies;
  const lines = elementLines(doc, bodies).filter(l => l.kind === 'gusset' || l.kind === 'end-cap');
  assert.deepEqual(lines.map(l => [l.kind, l.size, l.bought]), [['gusset', 'plate 5 thick, legs 120 × 100, clipped 15', false], ['end-cap', 'plate 4 thick, over, 1600 mm²', false]]);
  const one = bomPanelDataOf(doc, d => evaluateDoc(d, 1), 'frame');
  const plates = one.bom.lines.filter(l => l.plate);
  assert.deepEqual(plates.map(l => [l.item, l.qty, l.plate!.thickness, l.plate!.area, l.plate!.volume]), [['gusset plate 5 mm', 1, 5, 5887.5, 29437.5], ['end-cap plate 4 mm', 1, 4, 1600, 6400]]);
  assert.equal(one.bom.plateQty, 2);
  assert.deepEqual(checkBom(one.view, one.bom), []);
  assert.ok(!one.made.some(m => m.kind === 'gusset' || m.kind === 'end-cap'), 'plates are not made elements as well');
  // (The purchase list: not bought; with made parts, their rows by kind and size.)
  assert.ok(!purchaseCsv(one).includes('plate'));
  assert.deepEqual(purchaseCsv(one, true).trim().split('\n').slice(2), ['2,gusset plate 5 mm,1,gusset,"5 mm plate, 5887.5 mm²",,,,', '3,end-cap plate 4 mm,1,end-cap,"4 mm plate, 1600 mm²",,,,']);
  // (Two copies: each plate line ×2.)
  const asm: StudioDoc = { ...emptyDoc(), instances: [0, 1].map(k => ({ id: `i${k}`, name: `frame ${k}`, doc, position: [0, 900 * k, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number] })) };
  const two = bomPanelDataOf(asm, d => evaluateDoc(d, 1));
  assert.deepEqual(two.bom.lines.filter(l => l.plate).map(l => [l.item, l.qty, l.parts]), [['gusset plate 5 mm', 2, ['i0:n1', 'i1:n1']], ['end-cap plate 4 mm', 2, ['i0:n2', 'i1:n2']]]);
  assert.deepEqual(checkBom(two.view, two.bom), []);
});

test('FRk1 seams as weld joints: the gusset\'s on each member (105, 85), the cap\'s round member 1\'s start (160), `<plate>.<member>`; sizes the thinner of plate and wall (3, an estimate); the cap a corner (butt) weld by default; in the weld list table', () => {
  const doc = part(), bodies = evaluated(doc).bodies, w = weldList(doc, bodies);
  const key = (node: number) => bodies.find(b => b.ref?.node === node && !b.cutPiece)!.key, m = bodies.filter(b => b.cutPiece).map(b => b.key);
  const plates = w.joints.filter(j => j.kind === 'gusset' || j.kind === 'cap');
  assert.deepEqual(plates.map(j => [j.id, j.kind, j.seamLength, j.end, j.weld.kind, j.weld.size, j.weld.sizeBasis, j.seamBasis]), [
    [`${key(1)}.${m[0]}`, 'gusset', 105, null, 'fillet', 3, 'estimate', 'exact'],
    [`${key(1)}.${m[1]}`, 'gusset', 85, null, 'fillet', 3, 'estimate', 'exact'],
    // (A cap sits flush with its member's outline: a corner weld by default, not a fillet — FRk2's rule.)
    [`${key(2)}.${m[0]}`, 'cap', 160, 'start', 'butt', 3, 'estimate', 'exact'],
  ]);
  assert.ok(plates.every(j => j.face), 'each on a face of its member');
  assert.ok(w.joints.some(j => j.kind === 'mitre'), 'the corner\'s mitre joint stays');
  const t = weldListTable(w, new Map());
  assert.deepEqual(t.rows.map(r => r[1]).filter(x => x !== 'MITRE'), ['GUSSET', 'GUSSET', 'END CAP']);
});

test('#5476 & #5479 cut list reconciles symmetric table members (3 rows 4/2/2), accessory plates (end-cap + gusset), and weld-bead mass to 0.0 g discrepancy with 3D part mass', async () => {
  const ROUND = { kind: 'rect-tube' as const, width: 40, height: 40, wall: 3, outerRadius: 6 };
  const points: [number, number, number][] = [[0, 0, 0], [600, 0, 0], [600, 400, 0], [0, 400, 0], [0, 0, 700], [600, 0, 700], [600, 400, 700], [0, 400, 700]];
  const segments: [number, number][] = [[0, 4], [1, 5], [2, 6], [3, 7], [4, 5], [5, 6], [6, 7], [7, 4]];
  let doc: StudioDoc = withNode(emptyDoc(), { kind: 'frame', points, segments, section: ROUND, corners: { default: 'mitre', multi: 'order' } });
  // Add an end cap on leg 0 start (4 mm) and a 60x60x8 mm gusset between leg 0 (body 0) and long rail 4 (body 4)
  doc = cap.build!(ctxOf(doc, [0]), { end: 'start', fit: 'over', t: 4 });
  doc = gusset.build!(ctxOf(doc, [0, 4]), { ...gusset.defaults!(ctxOf(doc, [0, 4])), l1: 60, l2: 60, t: 8, clip: 10 });
  // Add a 3 mm fillet weld bead on the gusset (node index 2)
  doc = withNode(doc, { kind: 'weld-bead', frame: 0, on: { gusset: 2 }, leg: 3 });

  const bodies = evaluated(doc).bodies;
  const list = partCutList(doc, bodies);
  assert.ok(list, 'partCutList returned a cut list');
  // #5476: 8 symmetric members group into 3 rows (4 / 2 / 2)
  assert.equal(list.rows.length, 3);
  assert.deepEqual(list.rows.map(r => r.quantity), [4, 2, 2]);
  assert.equal(list.totals.quantity, 8);

  // #5479: plates (end-cap + gusset) and weld-bead bodies are aggregated and reconcile to 0.0 g with 3D part mass
  assert.equal(list.plates?.length, 2);
  assert.deepEqual(list.plates!.map(p => p.kind).sort(), ['end-cap', 'gusset']);
  assert.equal(list.weldBeads?.length, 1);
  assert.ok(list.weldBeads![0].volume > 0 && list.weldBeads![0].mass > 0);
  assert.ok(list.summary, 'summary present');
  assert.equal(list.summary!.plateCount, 2);
  assert.equal(list.summary!.weldBeadCount, 1);

  const partMassG = (massProperties(doc, bodies) as { mass: number }[]).reduce((s, m) => s + m.mass, 0);
  // massProperties rounds each body mass to 3 decimals (r3), so exact reconciliation is within 0.005 g across 11 bodies
  const exactPartMassG = bodies.reduce((s, b) => s + (b.volume ?? 0) * 2.7 * 1e-3, 0);
  assert.ok(Math.abs(list.summary!.totalMassG - exactPartMassG) <= 1e-9, `exact reconciliation: ${list.summary!.totalMassG} vs ${exactPartMassG}`);
  assert.ok(Math.abs(list.summary!.totalMassG - partMassG) <= 0.005, `display reconciliation: ${list.summary!.totalMassG} vs ${partMassG}`);
  assert.ok(Math.abs(list.summary!.totalMassKg - list.summary!.totalMassG / 1000) <= 1e-12);

  // Drawing table notes report both accessory plates and weld beads
  const table = cutListTable(list);
  assert.ok(table.notes!.some(n => n.includes('2 accessory plates') && n.includes('1 weld bead')), JSON.stringify(table.notes));

  // Chat cut_list tool validates against contract schema and exposes plates, weldBeads, summary
  const toolRes = await dispatchTool({ doc, bodies }, 'cut_list', {}, async d => evaluated(d));
  assert.ok(!toolRes.isError, toolRes.content);
  const parsed = JSON.parse(toolRes.content);
  assert.deepEqual(validate(outputSchemaOf('cut_list')!, parsed), [], 'cut_list output matches contract schema');
  assert.equal(parsed.plates.length, 2);
  assert.equal(parsed.weldBeads.length, 1);
  assert.ok(Math.abs(parsed.summary.totalMassG - exactPartMassG) <= 1e-9);

  // CE3b: physicalOverride.massKg on a frame member, an accessory plate, and a weld bead simultaneously
  const memberBody = bodies.find(b => b.cutPiece)!;
  const plateBody = bodies.find(b => b.element?.kind === 'end-cap')!;
  const beadBody = bodies.find(b => b.element?.kind === 'weld-bead')!;
  let overriddenDoc = withLook(doc, memberBody, { physicalOverride: { massKg: 2.5, provenance: 'measured' } });
  overriddenDoc = withLook(overriddenDoc, plateBody, { physicalOverride: { massKg: 0.05, provenance: 'measured' } });
  overriddenDoc = withLook(overriddenDoc, beadBody, { physicalOverride: { massKg: 0.01, provenance: 'measured' } });
  const overriddenList = partCutList(overriddenDoc, bodies)!;
  const overriddenExactMassG = bodies.reduce((sum, b) => {
    if (b.key === memberBody.key) return sum + 2500;
    if (b.key === plateBody.key) return sum + 50;
    if (b.key === beadBody.key) return sum + 10;
    return sum + (b.volume ?? 0) * 2.7 * 1e-3;
  }, 0);
  assert.ok(Math.abs(overriddenList.summary!.totalMassG - overriddenExactMassG) <= 1e-9, `override exact reconciliation: ${overriddenList.summary!.totalMassG} vs ${overriddenExactMassG}`);
  const overriddenMassPropsG = (massProperties(overriddenDoc, bodies) as { mass: number }[]).reduce((s, m) => s + m.mass, 0);
  assert.ok(Math.abs(overriddenList.summary!.totalMassG - overriddenMassPropsG) <= 0.005, `override massProperties reconciliation: ${overriddenList.summary!.totalMassG} vs ${overriddenMassPropsG}`);
  assert.ok(Math.abs(overriddenList.summary!.weldBeadMass - 10) <= 1e-9);

  // When no plates or weld beads exist, arrays are empty and drawing table omits accessory note
  const bareDoc = withNode(emptyDoc(), { kind: 'frame', points, segments, section: ROUND, corners: { default: 'mitre', multi: 'order' } });
  const bareBodies = evaluated(bareDoc).bodies;
  const bareList = partCutList(bareDoc, bareBodies)!;
  assert.equal(bareList.plates!.length, 0);
  assert.equal(bareList.weldBeads!.length, 0);
  assert.equal(bareList.summary!.plateCount, 0);
  assert.equal(bareList.summary!.weldBeadCount, 0);
  assert.ok(Math.abs(bareList.summary!.totalMassG - bareList.totals.mass) <= 1e-9);
  assert.ok(!cutListTable(bareList).notes!.some(n => n.startsWith('Accessories:')));
});
