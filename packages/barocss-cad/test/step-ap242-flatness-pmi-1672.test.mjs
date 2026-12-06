import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  exportStep,
  faceGeometry,
  importStepWithReport,
  inspectStepFlatnessPmi,
  verifyAp242FlatnessPmi,
} from '../dist/index.js';

const STAMP = '2026-12-06T00:00:00';

function twoSymmetricFacesPlate() {
  // 40 × 30 × 12 mm plate: left face (X=0) and right face (X=40) have identical 30 × 12 mm dimensions.
  const out = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { id: 'pad', kind: 'extrude', sketch: 's', height: 12 },
    ],
  });
  const brep = out.outputs[0].brep;
  const planes = brep.faces.map(f => ({ face: f, geom: faceGeometry(f) }));
  const left = planes.find(p => p.geom.kind === 'plane' && Math.abs(p.geom.n[0] + 1) < 1e-6);
  const right = planes.find(p => p.geom.kind === 'plane' && Math.abs(p.geom.n[0] - 1) < 1e-6);
  assert.ok(left && right, 'expected left (X=0) and right (X=40) planar faces');
  return { brep, leftName: left.face.name ?? left.face.id, rightName: right.face.name ?? right.face.id };
}

test('#1672 AP242 flatness 0.10 / 0.30 mm on two identically-sized faces traces Part 21/EXPRESS links and rejects swapped-face control', () => {
  const { brep, leftName, rightName } = twoSymmetricFacesPlate();
  assert.notEqual(leftName, rightName);

  const step = exportStep(brep, {
    name: "O'Brien Panel Ω",
    timestamp: STAMP,
    flatnessPmi: [
      {
        id: 'SA-LEFT',
        name: "FCF-A O'Brien Ω",
        description: "O'Brien plate — left datum pad",
        toleranceMM: 0.10,
        targetFaceId: leftName,
      },
      {
        id: 'SA-RIGHT',
        name: 'FCF-B Right Pad',
        description: 'Right mounting face flatness',
        toleranceMM: 0.30,
        targetFaceId: rightName,
      },
    ],
  });

  // 1. Real AP242 schema and protocol
  assert.match(step, /FILE_SCHEMA\(\('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF/);
  assert.match(step, /APPLICATION_PROTOCOL_DEFINITION\('international standard','ap242_managed_model_based_3d_engineering',2014,/);

  // 2. Part 21 apostrophe escaping ('') and Unicode encoding (\X4\000003A9\X0\) — never raw unescaped apostrophe
  assert.ok(!step.includes("'O'Brien"), 'unescaped apostrophe in Part 21 string is illegal');
  assert.ok(step.includes("O''Brien"), 'apostrophe must be doubled per ISO 10303-21');
  assert.ok(step.includes('\\X4\\000003A9\\X0\\'), 'Unicode Ω must be Part 21 encoded');

  // 3. Independent Part 21 / EXPRESS link verification passes for exact face bindings
  const ok = verifyAp242FlatnessPmi(step, [
    { targetFaceName: leftName, toleranceMM: 0.10, name: "FCF-A O'Brien Ω", description: "O'Brien plate — left datum pad" },
    { targetFaceName: rightName, toleranceMM: 0.30, name: 'FCF-B Right Pad', description: 'Right mounting face flatness' },
  ]);
  assert.equal(ok.verified, true, ok.mismatches.join('\n'));
  assert.equal(ok.report.flatness.length, 2);
  assert.deepEqual(ok.report.flatness.map(r => r.unit), ['mm', 'mm']);
  assert.equal(ok.report.unsupportedPmi.length, 0);
  assert.equal(ok.report.invalidFlatness.length, 0);

  // 4. Swapped-face negative control MUST FAIL even though both faces have identical 30 × 12 mm dimensions
  const swapped = verifyAp242FlatnessPmi(step, [
    { targetFaceName: leftName, toleranceMM: 0.30 },
    { targetFaceName: rightName, toleranceMM: 0.10 },
  ]);
  assert.equal(swapped.verified, false, 'swapped faces must NOT pass verification');
  assert.ok(swapped.mismatches.length >= 2, JSON.stringify(swapped.mismatches));

  // 5. Full B-rep reimport resolves each flatness PMI record to the actual 3D imported face (X=0 vs X=40)
  const imported = importStepWithReport(step);
  assert.equal(checkBrep(imported.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(imported.brep, 1).volume - 40 * 30 * 12) < 1e-7);
  assert.equal(imported.flatnessPmi.length, 2);

  for (const rec of imported.flatnessPmi) {
    assert.equal(rec.targetImportedFaceIds?.length, 1);
    const face = imported.brep.faces.find(f => f.id === rec.targetImportedFaceIds[0]);
    assert.ok(face, `imported face ${rec.targetImportedFaceIds[0]} must exist`);
    const g = faceGeometry(face);
    assert.equal(g.kind, 'plane');
    if (Math.abs(rec.toleranceMM - 0.10) < 1e-9) {
      assert.ok(Math.abs(g.o[0] - 0) < 1e-6 && Math.abs(g.n[0] + 1) < 1e-6, `0.10 mm must bind X=0 left face, got ${JSON.stringify(g)}`);
    } else {
      assert.ok(Math.abs(rec.toleranceMM - 0.30) < 1e-9);
      assert.ok(Math.abs(g.o[0] - 40) < 1e-6 && Math.abs(g.n[0] - 1) < 1e-6, `0.30 mm must bind X=40 right face, got ${JSON.stringify(g)}`);
    }
  }
});

test('#1672 rejects unlinked FLATNESS_TOLERANCE, DRAUGHTING_CALLOUT lookalikes, and discloses unsupported PMI honestly', () => {
  const { brep, leftName } = twoSymmetricFacesPlate();
  const baseStep = exportStep(brep, {
    name: 'Plate',
    timestamp: STAMP,
    flatnessPmi: [{ name: 'FCF-A', toleranceMM: 0.10, targetFaceId: leftName }],
  });

  // 1. String decoy must never register as flatness PMI
  const plain = exportStep(brep, { name: 'Plain', timestamp: STAMP });
  assert.match(plain, /AUTOMOTIVE_DESIGN/, 'unaffected export keeps AP214 bytes');
  const maxId = Math.max(...[...plain.matchAll(/^#(\d+)=/gm)].map(m => +m[1]));
  const withDecoy = plain.replace(
    /ENDSEC;\nEND-ISO-10303-21;/,
    `#${maxId + 1}=DESCRIPTIVE_REPRESENTATION_ITEM('note','FLATNESS_TOLERANCE 0.10 mm');\nENDSEC;\nEND-ISO-10303-21;`,
  );
  assert.equal(inspectStepFlatnessPmi(withDecoy).flatness.length, 0);

  // 2. Bogus DRAUGHTING_CALLOUT (legacy #1660 shape) is flagged unsupported and fails verification
  const maxBaseId = Math.max(...[...baseStep.matchAll(/^#(\d+)=/gm)].map(m => +m[1]));
  const withCallout = baseStep.replace(
    /ENDSEC;\nEND-ISO-10303-21;/,
    `#${maxBaseId + 1}=DRAUGHTING_CALLOUT('FCF-FAKE',());\nENDSEC;\nEND-ISO-10303-21;`,
  );
  const calloutCheck = verifyAp242FlatnessPmi(withCallout, [{ targetFaceName: leftName, toleranceMM: 0.10 }]);
  assert.equal(calloutCheck.verified, false);
  assert.ok(calloutCheck.report.unsupportedPmi.some(u => u.type === 'DRAUGHTING_CALLOUT'));

  // 3. Unlinked FLATNESS_TOLERANCE (SHAPE_ASPECT has no GEOMETRIC_ITEM_SPECIFIC_USAGE) is rejected as invalid
  const unlinked = baseStep.replace(/^#\d+=GEOMETRIC_ITEM_SPECIFIC_USAGE\([^\n]+\n/m, '');
  const unlinkedCheck = verifyAp242FlatnessPmi(unlinked, [{ targetFaceName: leftName, toleranceMM: 0.10 }]);
  assert.equal(unlinkedCheck.verified, false);
  assert.equal(unlinkedCheck.report.flatness.length, 0);
  assert.equal(unlinkedCheck.report.invalidFlatness.length, 1);
  assert.match(unlinkedCheck.report.invalidFlatness[0].reason, /GEOMETRIC_ITEM_SPECIFIC_USAGE/);
});

test('#1672 / #806 preserves Panel Ω body/face RGB colours alongside AP242 flatness PMI and rejects unknown target face', () => {
  const { brep, leftName, rightName } = twoSymmetricFacesPlate();
  const step = exportStep(brep, {
    name: 'Panel Ω',
    timestamp: STAMP,
    surfaceColour: (_b, face) => {
      if (!face) return '#cc6633';
      if ((face.name ?? face.id) === leftName) return '#1267ab';
      return undefined;
    },
    flatnessPmi: [
      { name: 'Flatness Left', toleranceMM: 0.10, targetFaceId: leftName },
      { name: 'Flatness Right', toleranceMM: 0.30, targetFaceId: rightName },
    ],
  });

  const imported = importStepWithReport(step);
  assert.equal(checkBrep(imported.brep, { strict: true }).valid, true);
  assert.equal(imported.flatnessPmi.length, 2);
  const leftFace = imported.brep.faces.find(f => f.name === leftName);
  const rightFace = imported.brep.faces.find(f => f.name === rightName);
  assert.equal(leftFace?.color, '#1267ab');
  assert.equal(imported.brep.bodies[0].color, '#cc6633');
  assert.equal(rightFace?.color, undefined);

  // Unknown target face refuses cleanly at export time
  assert.throws(
    () => exportStep(brep, {
      name: 'Panel Ω',
      flatnessPmi: [{ name: 'Bad', toleranceMM: 0.1, targetFaceId: 'nonexistent.face' }],
    }),
    /not found among exported ADVANCED_FACE/,
  );
});
