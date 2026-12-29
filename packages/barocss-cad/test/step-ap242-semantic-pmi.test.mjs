import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BrepError,
  DEFAULT_BAROCSS_STEP_UUID_NAMESPACE,
  brepFromPrismatic,
  checkBrep,
  evaluateCadPart,
  exportStep,
  faceGeometry,
  importStepWithReport,
  inspectStepPersistentUuids,
  inspectStepSemanticPmi,
  isValidUuid,
  prismaticFromProfile,
  uuidv5,
  verifyAp242PersistentUuids,
  verifyAp242SemanticPmi,
} from '../dist/index.js';

const STAMP = '2026-12-11T00:00:00';

function buildMachinedFlangePlate() {
  const out = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'base', kind: 'sketch', profile: 'rectangle', min: [-30, -20], max: [30, 20] },
      { id: 'pad', kind: 'extrude', sketch: 'base', height: 14 },
      { id: 'bore', kind: 'hole', target: 'pad', center: [0, 0], radius: 10 },
    ],
  });
  const brep = out.outputs[0].brep;
  const geoms = brep.faces.map(f => ({ face: f, geom: faceGeometry(f) }));
  const bottom = geoms.find(g => g.geom.kind === 'plane' && Math.abs(g.geom.n[2] + 1) < 1e-6);
  const left = geoms.find(g => g.geom.kind === 'plane' && Math.abs(g.geom.n[0] + 1) < 1e-6);
  const top = geoms.find(g => g.geom.kind === 'plane' && Math.abs(g.geom.n[2] - 1) < 1e-6);
  const bore = geoms.find(g => g.geom.kind === 'cylinder');
  assert.ok(bottom && left && top && bore, 'expected bottom, left, top planes and cylindrical bore');
  return {
    brep,
    bottomName: bottom.face.name ?? bottom.face.id,
    leftName: left.face.name ?? left.face.id,
    topName: top.face.name ?? top.face.id,
    boreName: bore.face.name ?? bore.face.id,
  };
}

test('#3371 AP242 semantic PMI roundtrip: datums, GD&T (flatness/perpendicularity/position/concentricity), dimensions, material & colors', () => {
  const { brep, bottomName, leftName, topName, boreName } = buildMachinedFlangePlate();

  const step = exportStep(brep, {
    name: 'Precision Flange',
    timestamp: STAMP,
    surfaceColour: (_b, face) => {
      if (!face) return '#94a3b8';
      const n = face.name ?? face.id;
      if (n === boreName) return '#d97706';
      if (n === bottomName) return '#2563eb';
      return undefined;
    },
    semanticPmi: {
      datums: [
        { label: 'A', name: 'Primary Datum A', targetFaceId: bottomName },
        { label: 'B', name: 'Secondary Datum B', targetFaceId: leftName },
      ],
      tolerances: [
        { name: 'FCF-Flatness-A', kind: 'flatness', toleranceMM: 0.05, targetFaceId: bottomName },
        { name: 'FCF-Perp-B', kind: 'perpendicularity', toleranceMM: 0.08, datumRefs: ['A'], targetFaceId: leftName },
        {
          name: 'FCF-Pos-Bore',
          kind: 'position',
          toleranceMM: 0.12,
          diameterZone: true,
          materialCondition: 'MMC',
          datumRefs: ['A', 'B'],
          targetFaceId: boreName,
        },
        { name: 'FCF-Conc-Bore', kind: 'concentricity', toleranceMM: 0.04, datumRefs: ['A'], targetFaceId: boreName },
      ],
      dimensions: [
        {
          name: 'Main Bore Diameter',
          kind: 'diameter',
          nominalMM: 20.0,
          plusToleranceMM: 0.05,
          minusToleranceMM: 0.02,
          targetFaceId: boreName,
        },
        {
          name: 'Plate Thickness',
          kind: 'linear',
          nominalMM: 14.0,
          plusToleranceMM: 0.10,
          minusToleranceMM: 0.10,
          targetFaceId: topName,
        },
      ],
      material: {
        name: 'Aluminum 6061-T6',
        specification: 'AMS 4027',
        densityKgPerM3: 2700,
        yieldStrengthMPa: 276,
        youngsModulusMPa: 68900,
      },
    },
  });

  // Must emit ISO 10303-242 schema and semantic entities
  assert.match(step, /FILE_SCHEMA\(\('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF/);
  assert.match(step, /DATUM_FEATURE\(/);
  assert.match(step, /PERPENDICULARITY_TOLERANCE\(\)/);
  assert.match(step, /POSITION_TOLERANCE\(\)/);
  assert.match(step, /CONCENTRICITY_TOLERANCE\(\)/);
  assert.match(step, /MODIFIED_GEOMETRIC_TOLERANCE\(\.MAXIMUM_MATERIAL_CONDITION\.\)/);
  assert.match(step, /MATERIAL_DESIGNATION\('Aluminum 6061-T6'/);

  // Independent verification passes on exact bindings
  const check = verifyAp242SemanticPmi(step, {
    datums: [
      { label: 'A', targetFaceName: bottomName },
      { label: 'B', targetFaceName: leftName },
    ],
    tolerances: [
      { kind: 'flatness', targetFaceName: bottomName, toleranceMM: 0.05 },
      { kind: 'perpendicularity', targetFaceName: leftName, toleranceMM: 0.08, datumRefs: ['A'] },
      { kind: 'position', targetFaceName: boreName, toleranceMM: 0.12, diameterZone: true, materialCondition: 'MMC', datumRefs: ['A', 'B'] },
      { kind: 'concentricity', targetFaceName: boreName, toleranceMM: 0.04, datumRefs: ['A'] },
    ],
    dimensions: [
      { kind: 'diameter', targetFaceName: boreName, nominalMM: 20.0, plusToleranceMM: 0.05, minusToleranceMM: -0.02 },
      { kind: 'linear', targetFaceName: topName, nominalMM: 14.0, plusToleranceMM: 0.10, minusToleranceMM: -0.10 },
    ],
    materialName: 'Aluminum 6061-T6',
    materialDensityKgPerM3: 2700,
    faceColors: {
      [boreName]: '#d97706',
      [bottomName]: '#2563eb',
    },
  });
  assert.equal(check.verified, true, check.mismatches.join('\n'));
  assert.equal(check.report.material?.specification, 'AMS 4027');
  assert.equal(check.report.material?.yieldStrengthMPa, 276);
  assert.equal(check.report.material?.youngsModulusMPa, 68900);
  assert.deepEqual(check.report.bodyColors, ['#94a3b8']);

  // Negative controls: wrong datum precedence or swapped faces must FAIL closed
  const wrongOrder = verifyAp242SemanticPmi(step, {
    tolerances: [
      { kind: 'position', targetFaceName: boreName, toleranceMM: 0.12, datumRefs: ['B', 'A'] },
    ],
  });
  assert.equal(wrongOrder.verified, false);

  // Full importStepWithReport resolves imported face IDs + preserves B-rep validity & colours
  const imported = importStepWithReport(step);
  assert.equal(checkBrep(imported.brep, { strict: true }).valid, true);
  assert.equal(imported.semanticPmi.datums.length, 2);
  assert.equal(imported.semanticPmi.tolerances.length, 4);
  assert.equal(imported.semanticPmi.dimensions.length, 2);
  assert.equal(imported.semanticPmi.material?.name, 'Aluminum 6061-T6');
  assert.equal(imported.brep.bodies[0].color, '#94a3b8');
  assert.equal(imported.brep.faces.find(f => f.name === boreName)?.color, '#d97706');
  assert.ok(imported.semanticPmi.tolerances.every(t => (t.targetImportedFaceIds?.length ?? 0) === 1));
});

test('#3371 AP242 surfaceColour upgrades schema cleanly without flatnessPmi and reads .POSITIVE. surface style usage', () => {
  const { brep, bottomName } = buildMachinedFlangePlate();
  const colouredOnly = exportStep(brep, {
    name: 'Anodized Part',
    timestamp: STAMP,
    surfaceColour: (_b, face) => (face ? ((face.name ?? face.id) === bottomName ? '#16a34a' : undefined) : '#334155'),
  });
  assert.match(colouredOnly, /AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF/);
  const imported = importStepWithReport(colouredOnly);
  assert.equal(imported.brep.bodies[0].color, '#334155');
  assert.equal(imported.brep.faces.find(f => f.name === bottomName)?.color, '#16a34a');

  // External CAD exporters frequently emit SURFACE_STYLE_USAGE(.POSITIVE., ...)
  const positiveStyleStep = colouredOnly.replace(/SURFACE_STYLE_USAGE\(\.BOTH\./g, 'SURFACE_STYLE_USAGE(.POSITIVE.');
  const reportPos = inspectStepSemanticPmi(positiveStyleStep);
  assert.equal(reportPos.faceColors[bottomName], '#16a34a');
  assert.deepEqual(reportPos.bodyColors, ['#334155']);
});

test('#5203 exportStep refuses missing, empty, or whitespace PMI targetFaceId with BrepError(INPUT) instead of TypeError', () => {
  const unnamedPrism = brepFromPrismatic(prismaticFromProfile({
    outer: [[-10, -10], [10, -10], [10, 10], [-10, 10]].map(([x, y]) => ({ kind: 'line', start: [x, y] })),
    height: 10,
    from: 0,
  }));

  const expectInputRefusal = (fn, label) => {
    assert.throws(
      fn,
      (err) =>
        err instanceof BrepError &&
        err.code === 'INPUT' &&
        /STEP PMI: .* targetFaceId must be a non-empty string/.test(err.message),
      `expected BrepError('INPUT') for ${label}`,
    );
  };

  for (const badId of [undefined, '', '   ', null, 42]) {
    expectInputRefusal(
      () =>
        exportStep(unnamedPrism, {
          timestamp: STAMP,
          semanticPmi: {
            manufacturingCallouts: [{ kind: 'weld-note', label: 'WN1', note: 'fillet weld', targetFaceId: badId }],
          },
        }),
      `manufacturingCallouts targetFaceId=${String(badId)}`,
    );

    expectInputRefusal(
      () =>
        exportStep(unnamedPrism, {
          timestamp: STAMP,
          semanticPmi: {
            threads: [{ designation: 'M8x1.25', majorDiameterMM: 8, pitchMM: 1.25, effectiveDepthMM: 10, internal: true, targetFaceId: badId }],
          },
        }),
      `threads targetFaceId=${String(badId)}`,
    );

    expectInputRefusal(
      () =>
        exportStep(unnamedPrism, {
          timestamp: STAMP,
          semanticPmi: {
            datums: [{ label: 'A', targetFaceId: badId }],
          },
        }),
      `datums targetFaceId=${String(badId)}`,
    );

    expectInputRefusal(
      () =>
        exportStep(unnamedPrism, {
          timestamp: STAMP,
          semanticPmi: {
            tolerances: [{ name: 'Flat-A', kind: 'flatness', toleranceMM: 0.05, targetFaceId: badId }],
          },
        }),
      `tolerances targetFaceId=${String(badId)}`,
    );

    expectInputRefusal(
      () =>
        exportStep(unnamedPrism, {
          timestamp: STAMP,
          semanticPmi: {
            dimensions: [{ name: 'Height', kind: 'linear', nominalMM: 10, targetFaceId: badId }],
          },
        }),
      `dimensions targetFaceId=${String(badId)}`,
    );

    expectInputRefusal(
      () =>
        exportStep(unnamedPrism, {
          timestamp: STAMP,
          flatnessPmi: [{ name: 'Flatness-1', toleranceMM: 0.02, targetFaceId: badId }],
        }),
      `flatnessPmi targetFaceId=${String(badId)}`,
    );
  }

  // Valid targetFaceId on manufacturingCallouts and threads continues to roundtrip cleanly
  const { brep, topName, boreName } = buildMachinedFlangePlate();
  const validStep = exportStep(brep, {
    name: 'Callout Flange',
    timestamp: STAMP,
    semanticPmi: {
      threads: [{ designation: 'M20x2.5', majorDiameterMM: 20, pitchMM: 2.5, effectiveDepthMM: 14, internal: true, targetFaceId: boreName }],
      manufacturingCallouts: [{ kind: 'weld-note', label: 'WN1', note: 'tig weld all around', targetFaceId: topName }],
    },
  });
  const report = inspectStepSemanticPmi(validStep);
  assert.equal(report.threads?.length, 1);
  assert.equal(report.threads?.[0].designation, 'M20x2.5');
  assert.equal(report.manufacturingCallouts?.length, 1);
  assert.equal(report.manufacturingCallouts?.[0].label, 'WN1');
});

test('AP242 deterministic RFC 4122 UUIDv5 generation, namespace isolation, AP214 backward compatibility, and tamper detection', () => {
  // 1. Official RFC 4122 Section 4.3 / Appendix B SHA-1 UUIDv5 vectors (DNS namespace)
  const DNS_NS = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';
  assert.equal(uuidv5(DNS_NS, 'www.widgets.com'), '21f7f8de-8051-5b89-8680-0195ef798b6a');
  assert.equal(uuidv5(DNS_NS, 'python.org'), '886313e1-3b8a-5372-9b90-0c9aee199e5d');
  assert.equal(isValidUuid(DEFAULT_BAROCSS_STEP_UUID_NAMESPACE), true);
  assert.equal(isValidUuid('not-a-uuid'), false);
  assert.throws(() => uuidv5('bad-namespace', 'face'), err => err instanceof BrepError && err.code === 'INPUT');

  // 2. AP214 default export omits persistent UUIDs for 100% backward compatibility
  const { brep } = buildMachinedFlangePlate();
  const ap214 = exportStep(brep, { name: 'flange', timestamp: STAMP });
  assert.match(ap214, /FILE_SCHEMA\(\('AUTOMOTIVE_DESIGN/);
  assert.doesNotMatch(ap214, /ID_ATTRIBUTE\(/);
  assert.doesNotMatch(ap214, /persistent_id_namespace/);
  const ap214Uuids = inspectStepPersistentUuids(ap214);
  assert.equal(ap214Uuids.isAp242, false);
  assert.equal(ap214Uuids.entries.length, 0);
  assert.equal(ap214Uuids.valid, true);
  assert.equal(verifyAp242PersistentUuids(ap214).verified, false);

  // Explicit AP214 + emitUuids: true or invalid uuidNamespace must be refused
  assert.throws(
    () => exportStep(brep, { name: 'flange', schema: 'AP214', emitUuids: true, timestamp: STAMP }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
  assert.throws(
    () => exportStep(brep, { name: 'flange', schema: 'AP242', uuidNamespace: 'invalid-uuid', timestamp: STAMP }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );

  // 3. AP242 default emits deterministic UUIDv5 IDs identical across independent rebuilds
  const rebuild = buildMachinedFlangePlate().brep;
  const ap242A = exportStep(brep, { name: 'flange Ω', schema: 'AP242', timestamp: STAMP });
  const ap242B = exportStep(rebuild, { name: 'flange Ω', schema: 'AP242', timestamp: STAMP });
  assert.equal(ap242A, ap242B, 'AP242 STEP with deterministic UUIDv5 must be byte-identical across rebuilds');
  assert.match(ap242A, /FILE_SCHEMA\(\('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF/);

  const verified = verifyAp242PersistentUuids(ap242A, {
    uuidNamespace: DEFAULT_BAROCSS_STEP_UUID_NAMESPACE,
    minEntries: brep.faces.length,
  });
  assert.equal(verified.verified, true, verified.mismatches.join('\n'));
  assert.equal(verified.report.entries.length, brep.faces.length);
  assert.equal(verified.report.duplicates.length, 0);
  assert.ok(verified.report.entries.every(e => e.validUuidFormat && e.matchesDeterministic === true));

  // 4. importStepWithReport preserves UUIDv5 metadata and binds each UUID to the imported B-rep face ID
  const imported = importStepWithReport(ap242A);
  assert.equal(imported.persistentUuids.valid, true);
  assert.equal(imported.persistentUuids.entries.length, brep.faces.length);
  const importedFaceSet = new Set(imported.brep.faces.map(f => f.id));
  for (const entry of imported.persistentUuids.entries) {
    assert.ok(entry.importedFaceId && importedFaceSet.has(entry.importedFaceId), `expected importedFaceId for ${entry.faceName}`);
  }

  // 5. Custom uuidNamespace produces completely disjoint UUIDs for identical keys
  const customNs = '12345678-1234-5234-8234-123456789abc';
  const ap242Custom = exportStep(brep, { name: 'flange Ω', schema: 'AP242', uuidNamespace: customNs, timestamp: STAMP });
  const verifiedCustom = verifyAp242PersistentUuids(ap242Custom, { uuidNamespace: customNs });
  assert.equal(verifiedCustom.verified, true, verifiedCustom.mismatches.join('\n'));
  assert.equal(verifyAp242PersistentUuids(ap242Custom, { uuidNamespace: DEFAULT_BAROCSS_STEP_UUID_NAMESPACE }).verified, false);
  const defaultUuids = new Set(verified.report.entries.map(e => e.uuid));
  for (const entry of verifiedCustom.report.entries) {
    assert.equal(defaultUuids.has(entry.uuid), false, 'custom namespace must isolate UUIDs');
  }

  // 6. Opt-out emitUuids: false under AP242 omits ID_ATTRIBUTE cleanly
  const ap242OptOut = exportStep(brep, { name: 'flange', schema: 'AP242', emitUuids: false, timestamp: STAMP });
  assert.match(ap242OptOut, /AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF/);
  assert.doesNotMatch(ap242OptOut, /ID_ATTRIBUTE\(/);
  assert.equal(inspectStepPersistentUuids(ap242OptOut).entries.length, 0);

  // 7. Negative tamper control: altering one hex digit in a UUID must fail deterministic verification
  const firstUuid = verified.report.entries[0].uuid;
  const tamperedUuid = firstUuid.slice(0, -1) + (firstUuid.endsWith('0') ? '1' : '0');
  const tamperedStep = ap242A.replace(firstUuid, tamperedUuid);
  const tamperedCheck = verifyAp242PersistentUuids(tamperedStep);
  assert.equal(tamperedCheck.verified, false);
  assert.ok(tamperedCheck.mismatches.some(m => /UUID mismatch/i.test(m)), tamperedCheck.mismatches.join('\n'));
});
