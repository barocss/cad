import test from 'node:test';
import assert from 'node:assert/strict';
import { assembly, Location, part } from '../src/api';
import { addInstanceMirror } from '../src/assembly/patterns';
import { emptyDoc, withNode, type BodyRef, type StudioDoc } from '../src/engine/doc';
import { evaluatePart } from '../src/engine/evaluate';
import { featureId } from '../src/doc/ids';
import { checkAssembly, declaredContact } from '../src/team/assembly';

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);
const solid = (node: number): BodyRef => ({ node, side: 'solid' });

function buildFlangeWithBoltCircle(holeCount: number) {
  let d = emptyDoc();
  d = withNode(d, { kind: 'sketch', profile: 'circle', center: [50, 50], radius: 44 });
  d = withNode(d, { kind: 'extrude', sketch: 0, height: 16 });
  const topFace = `${featureId(d.nodes, 1)}.top`;
  d = withNode(d, { kind: 'hole', parent: solid(1), center: [80, 50], radius: 2.8, depth: 12 });
  const holeCyl = `${featureId(d.nodes, 2)}.side0`;
  if (holeCount > 1) {
    d = withNode(d, {
      kind: 'circular-feature-pattern',
      parent: solid(2),
      axis: 'z',
      pivot: [50, 50, 0],
      count: holeCount,
      span: 360,
      full: true,
    });
  }
  return { part: part('flange', d).material('al6061'), topFace, holeCyl };
}

function buildSocketBolt(headRadius = 4.2) {
  let d = emptyDoc();
  d = withNode(d, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 2.4 });
  d = withNode(d, { kind: 'extrude', sketch: 0, height: 9 });
  const shankCyl = `${featureId(d.nodes, 1)}.side0`;
  d = withNode(d, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: headRadius });
  d = withNode(d, { kind: 'extrude', sketch: 2, from: 9, height: 4 });
  const underHead = `${featureId(d.nodes, 3)}.bottom`;
  d = withNode(d, { kind: 'union', left: solid(1), right: solid(3) });
  return { part: part('bolt', d).material('ss304'), shankCyl, underHead };
}

test('#5068: circular and linear patterned occurrences inherit declared seed mate contact with their host while preserving PARTS_MEET and sibling PARTS_TOUCH checks', async () => {
  const flange = buildFlangeWithBoltCircle(4);
  const bolt = buildSocketBolt();

  const asm = assembly('flange_bolt_circle', flange.part)
    .addPart('bolt', bolt.part, { at: Location.at([80, 50, 16]) })
    .addMate('concentric', { part: 'base', face: flange.holeCyl }, { part: 'bolt', face: bolt.shankCyl })
    .addMate('coincident', { part: 'base', face: flange.topFace }, { part: 'bolt', face: bolt.underHead })
    .pattern('bolt', { kind: 'circular', axis: [0, 0, 1], origin: [50, 50, 16], count: 4, angle: 90 });

  assert.deepEqual(asm.problems(), []);
  const res = await checkAssembly(asm.doc, evaluate);
  assert.equal(res.verdict, 'pass', JSON.stringify(res.findings));
  const touches = res.findings.filter(f => f.code === 'PARTS_TOUCH' || f.code === 'PARTS_MEET');
  assert.deepEqual(touches, []);
  const expected = res.findings.filter(f => f.code === 'EXPECTED_CONTACT');
  assert.equal(expected.length, 4);
  assert.ok(expected.some(f => /inherited via pattern/.test(f.message)));

  // Missing bolt hole on flange: patterned bolt plunges into solid metal -> meshesMeet still catches PARTS_MEET ('fail')!
  const singleHoleFlange = buildFlangeWithBoltCircle(1);
  const collidingAsm = assembly('flange_missing_holes', singleHoleFlange.part)
    .addPart('bolt', bolt.part, { at: Location.at([80, 50, 16]) })
    .addMate('concentric', { part: 'base', face: singleHoleFlange.holeCyl }, { part: 'bolt', face: bolt.shankCyl })
    .addMate('coincident', { part: 'base', face: singleHoleFlange.topFace }, { part: 'bolt', face: bolt.underHead })
    .pattern('bolt', { kind: 'circular', axis: [0, 0, 1], origin: [50, 50, 16], count: 4, angle: 90 });
  const collidingRes = await checkAssembly(collidingAsm.doc, evaluate);
  assert.equal(collidingRes.verdict, 'fail');
  assert.equal(collidingRes.findings.filter(f => f.code === 'PARTS_MEET').length, 3);

  // Two sibling pattern copies touching each other (same root seed) are NOT declared contact -> PARTS_TOUCH ('undecided')
  const slab = part('slab').box({ w: 80, d: 40, h: 10 }).material('steel');
  const block = part('pad').box({ w: 15, d: 15, h: 8 }).material('al6061');
  const touchingSiblings = assembly('sibling_touch', slab)
    .addPart('pad', block, { at: Location.at([10, 10, 10]) })
    .addMate('coincident', { part: 'base', face: b => b.faces().facing('+z') }, { part: 'pad', face: b => b.faces().facing('-z') })
    .pattern('pad', { kind: 'linear', direction: [1, 0, 0], spacing: 15, count: 2 });
  assert.equal(declaredContact(touchingSiblings.doc, 'p1', 'pat1-1'), null);
  const sibRes = await checkAssembly(touchingSiblings.doc, evaluate);
  assert.equal(sibRes.verdict, 'undecided');
  assert.ok(sibRes.findings.some(f => f.code === 'PARTS_TOUCH' && f.entities?.includes('p1') && f.entities?.includes('pat1-1')));
});

test('#5068: mirrored occurrences inherit declared seed contact with host without excusing seed-to-mirror touch', async () => {
  const slab = part('slab').box({ w: 100, d: 60, h: 10 }).material('al6061');
  const bracket = part('bracket').box({ w: 16, d: 20, h: 12 }).material('steel');
  const baseAsm = assembly('mirrored_brackets', slab)
    .addPart('bracket_l', bracket, { at: Location.at([14, 20, 10]) })
    .addMate('coincident', { part: 'base', face: b => b.faces().facing('+z') }, { part: 'bracket_l', face: b => b.faces().facing('-z') });
  const mirroredDoc = addInstanceMirror(baseAsm.doc, { seed: 'p1', plane: { origin: [50, 0, 0], normal: [1, 0, 0] } }).doc;
  const mirrorOcc = mirroredDoc.instances!.find(i => i.mirror !== undefined)!;
  assert.match(declaredContact(mirroredDoc, 'base', mirrorOcc.id) ?? '', /the mate m1 \(inherited via mirror/);
  assert.equal(declaredContact(mirroredDoc, 'p1', mirrorOcc.id), null);
  const res = await checkAssembly(mirroredDoc, evaluate);
  assert.equal(res.verdict, 'pass', JSON.stringify(res.findings));
});
