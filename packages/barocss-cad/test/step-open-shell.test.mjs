import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  brepMassProperties,
  brepSurfaceArea,
  checkBrep,
  evaluateCadPart,
  exportStep,
  exportStepAssembly,
  importStep,
  importStepAssembly,
  mergeBreps,
  stepMeshes,
  stepValidationProperties,
  subdBrep,
} from '../dist/index.js';
import { brepBounds } from '../dist/brep/brep-bounds.js';

const __dir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dir, '../../..');

function openBoxCage(w = 30, d = 24, h = 18) {
  const hw = w / 2, hd = d / 2;
  return {
    positions: [
      -hw, -hd, 0,  hw, -hd, 0,  hw, hd, 0,  -hw, hd, 0,
      -hw, -hd, h,  hw, -hd, h,  hw, hd, h,  -hw, hd, h,
    ],
    faces: [
      [0, 3, 2, 1], // bottom
      [0, 1, 5, 4], // front
      [1, 2, 6, 5], // right
      [2, 3, 7, 6], // back
      [3, 0, 4, 7], // left
    ],
  };
}

function closedBoxCage(w = 20, d = 20, h = 20, tx = 60) {
  const hw = w / 2, hd = d / 2;
  return {
    positions: [
      tx - hw, -hd, 0,  tx + hw, -hd, 0,  tx + hw, hd, 0,  tx - hw, hd, 0,
      tx - hw, -hd, h,  tx + hw, -hd, h,  tx + hw, hd, h,  tx - hw, hd, h,
    ],
    faces: [
      [0, 3, 2, 1],
      [4, 5, 6, 7],
      [0, 1, 5, 4],
      [1, 2, 6, 5],
      [2, 3, 7, 6],
      [3, 0, 4, 7],
    ],
  };
}

/** Curved 3x2 quad fender sheet with a raised central arch and flared outer lip. */
function openFenderCage() {
  const xs = [0, 25, 50, 75];
  const ys = [0, 20, 42];
  const zAt = (i, j) => {
    const u = i / 3, v = j / 2;
    const arch = 14 * Math.sin(Math.PI * u);
    const flare = j === 2 ? -6 : j === 1 ? 8 : 2;
    return arch + flare + (v - 0.5) * 4;
  };
  const positions = [];
  for (let j = 0; j < ys.length; j++) {
    for (let i = 0; i < xs.length; i++) {
      positions.push(xs[i], ys[j], zAt(i, j));
    }
  }
  const idx = (i, j) => j * 4 + i;
  const faces = [];
  for (let j = 0; j < 2; j++) {
    for (let i = 0; i < 3; i++) {
      faces.push([idx(i, j), idx(i + 1, j), idx(i + 1, j + 1), idx(i, j + 1)]);
    }
  }
  return { positions, faces };
}

function assertBoundsClose(a, b, tol = 1e-4) {
  for (let k = 0; k < 3; k++) {
    assert.ok(Math.abs(a.min[k] - b.min[k]) <= tol, `min[${k}] mismatch: ${a.min[k]} vs ${b.min[k]}`);
    assert.ok(Math.abs(a.max[k] - b.max[k]) <= tol, `max[${k}] mismatch: ${a.max[k]} vs ${b.max[k]}`);
  }
}

test('open SubD sheet (fender & open box & d1339 fixture) exports OPEN_SHELL + SHELL_BASED_SURFACE_MODEL and round-trips strictly', () => {
  const d1339Raw = JSON.parse(readFileSync(resolve(repoRoot, 'packages/barocss-cad/test/fixtures/d1339-open-subd.bcad'), 'utf8'));
  const d1339Cage = d1339Raw.nodes.find(n => n.kind === 'subd').cage;

  for (const [label, cage, steps] of [
    ['open-box-step1', openBoxCage(), 1],
    ['open-box-step2', openBoxCage(), 2],
    ['open-fender-step2', openFenderCage(), 2],
    ['d1339-open-subd', d1339Cage, 1],
  ]) {
    const srcBrep = subdBrep(cage, { id: label, steps });
    assert.equal(srcBrep.bodies[0].kind, 'sheet', `${label} source is a sheet`);
    assert.equal(srcBrep.shells[0].closed, false, `${label} shell is open`);

    const step = exportStep(srcBrep, { name: label, timestamp: '2026-12-01T00:00:00' });
    assert.match(step, /=OPEN_SHELL\(/, `${label} emits OPEN_SHELL`);
    assert.match(step, /=SHELL_BASED_SURFACE_MODEL\(/, `${label} emits SHELL_BASED_SURFACE_MODEL`);
    assert.match(step, /=MANIFOLD_SURFACE_SHAPE_REPRESENTATION\(/, `${label} emits MANIFOLD_SURFACE_SHAPE_REPRESENTATION`);
    assert.match(step, /AUTOMOTIVE_DESIGN/, `${label} uses AP214 for exact B-rep sheet`);
    assert.equal((step.match(/=MANIFOLD_SOLID_BREP\(/g) ?? []).length, 0, `${label} must not fake MANIFOLD_SOLID_BREP`);
    assert.equal(stepMeshes(step), null, `${label} exact sheet must not report tessellated-only mesh`);

    const props = stepValidationProperties(step);
    assert.equal(props.volume, undefined, `${label} open sheet must not claim volume`);
    assert.ok(props.area !== undefined && props.area > 0, `${label} writes surface area validation`);
    assert.ok(props.box !== undefined, `${label} writes bounding box validation`);

    const roundTripped = importStep(step, { id: `${label}_rt` });
    const report = checkBrep(roundTripped, { strict: true });
    assert.equal(report.valid, true, `${label} strict checkBrep valid: ${report.issues.map(i => i.message).join('; ')}`);
    assert.equal(roundTripped.bodies.length, 1);
    assert.equal(roundTripped.bodies[0].kind, 'sheet');
    assert.equal(roundTripped.shells.length, 1);
    assert.equal(roundTripped.shells[0].closed, false);
    assert.equal(roundTripped.faces.length, srcBrep.faces.length, `${label} face count matches`);

    const srcArea = brepSurfaceArea(srcBrep);
    const rtArea = brepSurfaceArea(roundTripped);
    assert.ok(Math.abs(rtArea - srcArea) <= 1e-4 * Math.max(1, srcArea), `${label} area ${rtArea} matches ${srcArea}`);
    assertBoundsClose(brepBounds(roundTripped), brepBounds(srcBrep), 1e-3);
    assertBoundsClose(props.box, brepBounds(srcBrep), 1e-3);
  }
});

test('ORIENTED_OPEN_SHELL with .F. reverses face senses cleanly inside SHELL_BASED_SURFACE_MODEL', () => {
  const sheet = subdBrep(openFenderCage(), { id: 'fender_ori', steps: 1 });
  const baseStep = exportStep(sheet, { name: 'fender_ori', timestamp: '2026-12-01T00:00:00' });
  const baseRt = importStep(baseStep, { id: 'base_rt' });

  // Wrap OPEN_SHELL #openId with ORIENTED_OPEN_SHELL('',*,#openId,.F.) inside SHELL_BASED_SURFACE_MODEL.
  const openMatch = baseStep.match(/^#(\d+)=OPEN_SHELL\(/m);
  assert.ok(openMatch);
  const openId = Number(openMatch[1]);
  const sbsmMatch = baseStep.match(/^#(\d+)=SHELL_BASED_SURFACE_MODEL\(([^,]+),\(#(\d+)\)\);/m);
  assert.ok(sbsmMatch);
  assert.equal(Number(sbsmMatch[3]), openId);
  const maxId = Math.max(...[...baseStep.matchAll(/^#(\d+)=/gm)].map(m => Number(m[1])));
  const orientedId = maxId + 1;
  const orientedStep = baseStep
    .replace(sbsmMatch[0], `#${sbsmMatch[1]}=SHELL_BASED_SURFACE_MODEL(${sbsmMatch[2]},(#${orientedId}));`)
    .replace('ENDSEC;\nEND-ISO-10303-21;', `#${orientedId}=ORIENTED_OPEN_SHELL('',*,#${openId},.F.);\nENDSEC;\nEND-ISO-10303-21;`);

  const flippedRt = importStep(orientedStep, { id: 'flipped_rt' });
  assert.equal(checkBrep(flippedRt, { strict: true }).valid, true);
  assert.equal(flippedRt.bodies[0].kind, 'sheet');
  assert.equal(flippedRt.shells[0].closed, false);
  assert.equal(flippedRt.faces.length, baseRt.faces.length);
  for (let i = 0; i < flippedRt.faces.length; i++) {
    assert.notEqual(flippedRt.faces[i].sense, baseRt.faces[i].sense, `face ${i} sense inverted by .F.`);
  }
});

test('closed solid regression control keeps MANIFOLD_SOLID_BREP and CLOSED_SHELL unchanged', () => {
  const solid = subdBrep(closedBoxCage(), { id: 'closed_subd', steps: 1 });
  const step = exportStep(solid, { name: 'closed_subd', timestamp: '2026-12-01T00:00:00' });
  assert.match(step, /=CLOSED_SHELL\(/);
  assert.match(step, /=MANIFOLD_SOLID_BREP\(/);
  assert.match(step, /=ADVANCED_BREP_SHAPE_REPRESENTATION\(/);
  assert.equal((step.match(/=OPEN_SHELL\(/g) ?? []).length, 0);
  assert.equal((step.match(/=SHELL_BASED_SURFACE_MODEL\(/g) ?? []).length, 0);
  const rt = importStep(step, { id: 'closed_rt' });
  assert.equal(checkBrep(rt, { strict: true }).valid, true);
  assert.equal(rt.bodies[0].kind, 'solid');
  assert.equal(rt.shells[0].closed, true);
  assert.ok(Math.abs(brepMassProperties(rt, 1).volume - brepMassProperties(solid, 1).volume) < 1e-4);
});

test('mixed solid + open sheet exports linked ADVANCED_BREP and MANIFOLD_SURFACE representations and round-trips both bodies', () => {
  const solid = subdBrep(closedBoxCage(), { id: 'solid_box', steps: 1 });
  const sheet = subdBrep(openFenderCage(), { id: 'open_fender', steps: 1 });

  for (const input of [[solid, sheet], mergeBreps([solid, sheet], { family: 'part', id: 'mixed' })]) {
    const step = exportStep(input, { name: 'mixed', timestamp: '2026-12-01T00:00:00' });
    assert.match(step, /=ADVANCED_BREP_SHAPE_REPRESENTATION\(/);
    assert.match(step, /=MANIFOLD_SURFACE_SHAPE_REPRESENTATION\(/);
    assert.match(step, /=SHAPE_REPRESENTATION_RELATIONSHIP\('','surface bodies',/);
    assert.equal((step.match(/=MANIFOLD_SOLID_BREP\(/g) ?? []).length, 1);
    assert.equal((step.match(/=SHELL_BASED_SURFACE_MODEL\(/g) ?? []).length, 1);

    const props = stepValidationProperties(step);
    assert.ok(Math.abs((props.volume ?? 0) - brepMassProperties(solid, 1).volume) <= 1e-4 * brepMassProperties(solid, 1).volume, 'volume counts solid only');
    const expectedArea = brepSurfaceArea(solid) + brepSurfaceArea(sheet);
    assert.ok(Math.abs((props.area ?? 0) - expectedArea) <= 1e-4 * expectedArea, 'area sums solid + sheet');

    const rt = importStep(step, { id: 'mixed_rt' });
    assert.equal(checkBrep(rt, { strict: true }).valid, true);
    assert.equal(rt.bodies.length, 2);
    assert.deepEqual(rt.bodies.map(b => b.kind).sort(), ['sheet', 'solid']);
    assert.equal(rt.faces.length, solid.faces.length + sheet.faces.length);
  }
});

test('exportStepAssembly / importStepAssembly preserves placed open SubD sheet bodies', () => {
  const solid = subdBrep(closedBoxCage(16, 16, 16, 0), { id: 'solid_part', steps: 1 });
  const sheet = subdBrep(openFenderCage(), { id: 'sheet_part', steps: 1 });
  const step = exportStepAssembly(
    {
      rootId: 'asm',
      definitions: [
        {
          id: 'asm',
          name: 'Mixed Assembly',
          breps: [],
          occurrences: [
            { id: 'occ_solid', name: 'Solid', definitionId: 'solid_def', placement: { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, 0] } },
            { id: 'occ_sheet', name: 'Sheet', definitionId: 'sheet_def', placement: { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [100, 0, 0] } },
          ],
        },
        { id: 'solid_def', name: 'Solid Part', breps: [solid], occurrences: [] },
        { id: 'sheet_def', name: 'Sheet Part', breps: [sheet], occurrences: [] },
      ],
    },
    { name: 'mixed-asm', timestamp: '2026-12-01T00:00:00' },
  );
  assert.match(step, /=OPEN_SHELL\(/);
  assert.match(step, /=SHELL_BASED_SURFACE_MODEL\(/);
  assert.match(step, /=MANIFOLD_SURFACE_SHAPE_REPRESENTATION\(/);

  const importedAsm = importStepAssembly(step, { id: 'mixed_asm_rt' });
  const sheetDef = importedAsm.definitions.find(d => d.breps.some(b => b.bodies.some(body => body.kind === 'sheet')));
  assert.ok(sheetDef, 'imported assembly retains sheet definition');
  assert.equal(checkBrep(sheetDef.breps[0], { strict: true }).valid, true);

  const flat = importStep(step, { id: 'mixed_asm_flat' });
  assert.equal(checkBrep(flat, { strict: true }).valid, true);
  assert.deepEqual(flat.bodies.map(b => b.kind).sort(), ['sheet', 'solid']);
  assert.ok(brepBounds(flat).max[0] >= 170, 'placed sheet retains x=100mm offset');
});

test('CadPartFeature subd exposes steps?: 1 | 2 | 3 with higher patch count, lower G1 cap deviation, and invalid value rejection', () => {
  const cage = openBoxCage();
  const basePart = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [{ id: 'fender', kind: 'subd', cage }],
  };
  const r1 = evaluateCadPart(basePart);
  const r2 = evaluateCadPart({
    ...basePart,
    features: [{ id: 'fender', kind: 'subd', cage, steps: 2 }],
  });
  const r3 = evaluateCadPart({
    ...basePart,
    features: [{ id: 'fender', kind: 'subd', cage, steps: 3 }],
  });

  const out1 = r1.outputs[0];
  const out2 = r2.outputs[0];
  const out3 = r3.outputs[0];
  assert.equal(out1.subd.steps, 1);
  assert.equal(out2.subd.steps, 2);
  assert.equal(out3.subd.steps, 3);
  assert.ok(out2.brep.faces.length > out1.brep.faces.length, `steps=2 faces (${out2.brep.faces.length}) > steps=1 (${out1.brep.faces.length})`);
  assert.ok(out3.brep.faces.length > out2.brep.faces.length, `steps=3 faces (${out3.brep.faces.length}) > steps=2 (${out2.brep.faces.length})`);
  assert.ok(out2.subd.maxDeviation < out1.subd.maxDeviation / 3, `steps=2 maxDeviation (${out2.subd.maxDeviation}) < steps=1 (${out1.subd.maxDeviation}) / 3`);
  assert.equal(checkBrep(out2.brep, { strict: true }).valid, true);
  assert.equal(checkBrep(out3.brep, { strict: true }).valid, true);

  const step2 = exportStep(out2.brep, { name: 'subd_steps2', timestamp: '2026-12-01T00:00:00' });
  const rt2 = importStep(step2, { id: 'subd_steps2_rt' });
  assert.equal(checkBrep(rt2, { strict: true }).valid, true);
  assert.equal(rt2.bodies[0].kind, 'sheet');
  assert.equal(rt2.faces.length, out2.brep.faces.length);

  assert.throws(
    () => evaluateCadPart({
      ...basePart,
      features: [{ id: 'fender', kind: 'subd', cage, steps: 4 }],
    }),
    err => err?.code === 'INPUT' && /steps must be 1, 2, or 3/.test(err.message),
  );
});
