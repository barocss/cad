import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkBrep, evaluateCadPart, projectBrepHiddenLines } from '@barocss/cad';
import { registerCadPartsOperations } from '../src/registry.ts';

registerCadPartsOperations();

const fixture = JSON.parse(readFileSync(resolve(process.cwd(), 'conformance/r12c/shaft-key-hub-ring-pin.json')));
const snapshot = evaluateCadPart(fixture.input.partDocument);
const breps = snapshot.outputs.map(output => output.brep);
const prefixes = snapshot.outputs.map(output => `${output.id}.`);
const iso = { toward: [275, -420, 235], up: [0, 0, 1] };

test('zero-clearance shaft-in-hub bore rim renders one continuous front arc without chord fragmentation (#868)', () => {
  const before = JSON.stringify(breps);
  const drawing = projectBrepHiddenLines(breps, iso, { segmentsPerQuarter: 12, prefixes });
  const frontArc = drawing.edges.find(edge => edge.name === 'kw.be.side0|oe.top#1');
  const backArc = drawing.edges.find(edge => edge.name === 'kw.be.side0|oe.top#2');
  assert.ok(frontArc && backArc);
  const visibleFront = frontArc.pieces.filter(piece => piece.visible && piece.ink !== false);
  const hiddenFront = frontArc.pieces.filter(piece => !piece.visible && piece.ink !== false);
  const visibleBack = backArc.pieces.filter(piece => piece.visible && piece.ink !== false);
  const hiddenBack = backArc.pieces.filter(piece => !piece.visible && piece.ink !== false);
  assert.equal(visibleFront.length, 1, 'front bore rim must be one unbroken arc');
  assert.equal(visibleFront[0].curve.kind, 'arc');
  assert.ok(visibleFront[0].curve.t1 - visibleFront[0].curve.t0 > 2.2);
  assert.equal(hiddenFront.length, 1, 'only the rear segment behind the shaft is hidden');
  assert.equal(visibleBack.length, 1);
  assert.equal(visibleBack[0].curve.kind, 'arc');
  assert.ok(visibleBack[0].curve.t1 - visibleBack[0].curve.t0 > 0.2);
  assert.equal(hiddenBack.length, 1, 'back half of bore rim remains hidden behind the shaft');
  assert.equal(JSON.stringify(breps), before, 'projection must not mutate input B-reps');
});

test('a genuine foreground plate still hides the covered interval of a front-facing concave bore rim', () => {
  const cover = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [5, -15], max: [11, -9] },
      { id: 'e', kind: 'extrude', sketch: 's', from: 24, height: 3 },
    ],
  }).outputs[0].brep;
  assert.ok(checkBrep(cover, { strict: true }).valid);
  const drawing = projectBrepHiddenLines([...breps, cover], iso, { segmentsPerQuarter: 12, prefixes: [...prefixes, 'cover.'] });
  const frontArc = drawing.edges.find(edge => edge.name === 'kw.be.side0|oe.top#1');
  assert.ok(frontArc);
  const visibleFront = frontArc.pieces.filter(piece => piece.visible && piece.ink !== false);
  const totalVisible = visibleFront.reduce((sum, p) => sum + (p.curve.kind === 'arc' ? p.curve.t1 - p.curve.t0 : 0), 0);
  assert.ok(visibleFront.length >= 2, 'foreground cover must split the visible front arc');
  assert.ok(totalVisible < 2.0, `foreground cover must reduce visible arc span, got ${totalVisible}`);
});

test('viewing from below keeps the top bore rim occluded behind the hub body', () => {
  const below = { toward: [275, -420, -235], up: [0, 0, 1] };
  const drawing = projectBrepHiddenLines(breps, below, { segmentsPerQuarter: 12, prefixes });
  const topRim = drawing.edges.find(edge => edge.name === 'kw.be.side0|oe.top#1');
  assert.ok(topRim);
  const visible = topRim.pieces.filter(piece => piece.visible && piece.ink !== false);
  assert.equal(visible.length, 0, 'top bore rim must stay hidden when viewed from below the hub');
});
