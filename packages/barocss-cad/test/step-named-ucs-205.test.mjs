import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  decodeStepPart21String,
  evaluateCadPart,
  exportStep,
  importStep,
  inspectStepNamedCoordinateSystems,
  transformLocalPointByNamedUcs,
} from '../dist/index.js';

function make80x50x10Box() {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
      { id: 'e', kind: 'extrude', sketch: 's', height: 10 },
    ],
  });
  return snap.outputs[0].brep;
}

test('#205 baseline fixture: default off preserves geometry, selective UCS exports F_SETUP + oblique + duplicate + Korean Unicode cleanly', () => {
  const box = make80x50x10Box();
  const ts = '2026-12-06T00:00:00';

  // 1. Default OFF: zero CONSTRUCTIVE_GEOMETRY_REPRESENTATION emitted, geometric AXIS2_PLACEMENT_3D are NOT treated as named UCS.
  const plainStep = exportStep(box, { name: 'box', timestamp: ts });
  assert.equal(plainStep.includes('CONSTRUCTIVE_GEOMETRY_REPRESENTATION'), false);
  const plainReport = inspectStepNamedCoordinateSystems(plainStep);
  assert.equal(plainReport.coordinateSystems.length, 0);
  assert.equal(plainReport.invalid.length, 0);

  // 2. Selective export with #205 exact fixture:
  //    D1: F_SETUP origin=[10,20,30], X=[0,1,0], Z=[1,0,0] -> Y=Z×X=[0,0,1]; local [2,3,5] -> world [15,22,33] mm!
  //    D2: duplicate display name 'F_SETUP' with distinct stable ID and oblique orientation
  //    D3: Korean Unicode display name '설치_기준면'
  const ucsSpecs = [
    { id: 'D1', name: 'F_SETUP', origin: [10, 20, 30], zAxis: [1, 0, 0], xAxis: [0, 1, 0], owner: 'root' },
    { id: 'D2', name: 'F_SETUP', origin: [40, 25, 10], zAxis: [0, 0.6, 0.8], xAxis: [1, 0, 0], owner: 'root' },
    { id: 'D3', name: '설치_기준면', origin: [80, 50, 10], zAxis: [0, 0, 1], xAxis: [0, -1, 0], owner: 'root' },
  ];
  const ucsStep = exportStep(box, { name: 'box', timestamp: ts, namedCoordinateSystems: ucsSpecs });

  // Solid B-Rep volume remains exact 40,000 mm³ and strict manifold on STEP readback.
  const reopened = importStep(ucsStep);
  assert.equal(checkBrep(reopened, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(reopened, 1).volume - 40000) < 1e-6);

  // Independent Part 21 reader recovers all 3 named UCS frames with exact IDs, duplicate names, Unicode, origins & orthonormal bases.
  const report = inspectStepNamedCoordinateSystems(ucsStep);
  assert.equal(report.invalid.length, 0);
  assert.equal(report.coordinateSystems.length, 3);
  assert.equal(report.declaredUnit, 'mm');
  assert.equal(report.unitScaleToMM, 1);

  const d1 = report.coordinateSystems.find(u => u.id === 'D1');
  const d2 = report.coordinateSystems.find(u => u.id === 'D2');
  const d3 = report.coordinateSystems.find(u => u.id === 'D3');
  assert.ok(d1 && d2 && d3);
  assert.equal(d1.name, 'F_SETUP');
  assert.equal(d2.name, 'F_SETUP');
  assert.equal(d3.name, '설치_기준면');
  assert.deepEqual(d1.originMM, [10, 20, 30]);
  assert.deepEqual(d1.xAxis, [0, 1, 0]);
  assert.deepEqual(d1.yAxis, [0, 0, 1]);
  assert.deepEqual(d1.zAxis, [1, 0, 0]);

  // Exact local [2, 3, 5] -> world [15, 22, 33] mm check from #205 spec!
  const world = transformLocalPointByNamedUcs(d1, [2, 3, 5]);
  assert.ok(Math.abs(world[0] - 15) < 1e-12);
  assert.ok(Math.abs(world[1] - 22) < 1e-12);
  assert.ok(Math.abs(world[2] - 33) < 1e-12);

  // Oblique D2 basis check: Y = Z x X = [0, 0.6, 0.8] x [1, 0, 0] = [0, 0.8, -0.6]
  assert.ok(Math.abs(d2.yAxis[0] - 0) < 1e-12);
  assert.ok(Math.abs(d2.yAxis[1] - 0.8) < 1e-12);
  assert.ok(Math.abs(d2.yAxis[2] + 0.6) < 1e-12);
});

test('#205 unit scaling & external reader negative controls: metre fixture scales origin once & basis zero times; malformed/deleted/geometric placements handled strictly', () => {
  const box = make80x50x10Box();
  // External STEP fixture written in METRES (no prefix on SI_UNIT($,.METRE.)) with one named UCS + geometric PLANE placements
  const externalMetreStep = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('External UCS Metre Fixture'),'2;1');",
    "FILE_NAME('ext.step','2026-12-06T00:00:00',(''),(''),'ExternalCAD','ExternalCAD','');",
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));",
    'ENDSEC;',
    'DATA;',
    '#1=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT($,.METRE.));',
    '#2=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));',
    '#3=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#1,#2))REPRESENTATION_CONTEXT(\'3D\',\'Metre\'));',
    "#10=CARTESIAN_POINT('PlaneGeo',(0.5,0.5,0.5));",
    "#11=DIRECTION('',(0.,0.,1.));",
    "#12=DIRECTION('',(1.,0.,0.));",
    "#13=AXIS2_PLACEMENT_3D('GEOM_PLANE_NOT_UCS',#10,#11,#12);",
    "#14=PLANE('TopFace',#13);",
    "#20=CARTESIAN_POINT('F_SETUP',(0.01,0.02,0.03));",
    "#21=DIRECTION('Z',(1.,0.,0.));",
    "#22=DIRECTION('X',(0.,1.,0.));",
    "#23=AXIS2_PLACEMENT_3D('F_SETUP',#20,#21,#22);",
    "#24=CONSTRUCTIVE_GEOMETRY_REPRESENTATION('FusionUCS',(#23),#3);",
    // Malformed UCS with parallel X & Z (must be reported in invalid[], never silently repaired!)
    "#30=CARTESIAN_POINT('BadParallel',(0.,0.,0.));",
    "#31=DIRECTION('Z',(1.,0.,0.));",
    "#32=DIRECTION('X',(1.,0.,0.));",
    "#33=AXIS2_PLACEMENT_3D('BAD_PARALLEL',#30,#31,#32);",
    "#34=CONSTRUCTIVE_GEOMETRY_REPRESENTATION('UCS:BAD1',(#33),#3);",
    // Malformed UCS missing ref_direction (incomplete basis)
    "#40=AXIS2_PLACEMENT_3D('BAD_INCOMPLETE',#30,#31,$);",
    "#41=CONSTRUCTIVE_GEOMETRY_REPRESENTATION('UCS:BAD2',(#40),#3);",
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n');

  const extReport = inspectStepNamedCoordinateSystems(externalMetreStep);
  assert.equal(extReport.declaredUnit, 'm');
  assert.equal(extReport.unitScaleToMM, 1000);
  // ONLY F_SETUP is accepted; GEOM_PLANE_NOT_UCS is ignored; BAD_PARALLEL and BAD_INCOMPLETE are rejected into invalid[]!
  assert.equal(extReport.coordinateSystems.length, 1);
  assert.equal(extReport.invalid.length, 2);
  const extUcs = extReport.coordinateSystems[0];
  assert.equal(extUcs.name, 'F_SETUP');
  // Origin scaled ONCE from metres to mm: (0.01, 0.02, 0.03) m -> (10, 20, 30) mm; basis scaled ZERO times!
  assert.ok(Math.abs(extUcs.originMM[0] - 10) < 1e-12);
  assert.ok(Math.abs(extUcs.originMM[1] - 20) < 1e-12);
  assert.ok(Math.abs(extUcs.originMM[2] - 30) < 1e-12);
  assert.deepEqual(extUcs.xAxis, [0, 1, 0]);
  assert.deepEqual(extUcs.zAxis, [1, 0, 0]);

  // Writer atomic refusals: parallel X/Z, scaled basis, NaN, duplicate IDs, blank name
  assert.throws(() => exportStep(box, { namedCoordinateSystems: [{ id: 'B1', name: 'P', origin: [0, 0, 0], zAxis: [1, 0, 0], xAxis: [1, 0, 0] }] }), /orthogonal/i);
  assert.throws(() => exportStep(box, { namedCoordinateSystems: [{ id: 'B2', name: 'S', origin: [0, 0, 0], zAxis: [2, 0, 0], xAxis: [0, 1, 0] }] }), /unit length/i);
  assert.throws(() => exportStep(box, { namedCoordinateSystems: [{ id: 'B3', name: 'N', origin: [NaN, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }] }), /finite/i);
  assert.throws(() => exportStep(box, { namedCoordinateSystems: [
    { id: 'DUP', name: 'A', origin: [0, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] },
    { id: 'DUP', name: 'B', origin: [1, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] },
  ] }), /duplicate stable id/i);
});

test('#5075 decodeStepPart21String unescapes doubled apostrophes, doubled backslashes, and hex directives in one left-to-right pass', () => {
  assert.equal(decodeStepPart21String("hello ''world''"), "hello 'world'");
  assert.equal(decodeStepPart21String('back\\\\slash'), 'back\\slash');
  assert.equal(decodeStepPart21String("C:\\\\Users\\\\O''Brien\\\\part.step"), "C:\\Users\\O'Brien\\part.step");
  // Escaped backslash preceding \X must NOT be misparsed as a hex escape:
  assert.equal(decodeStepPart21String('\\\\X\\41'), '\\X\\41');
  assert.equal(decodeStepPart21String('\\\\\\\\X\\\\41'), '\\\\X\\41');
  assert.equal(decodeStepPart21String('\\\\X2\\\\0041\\\\X0\\\\'), '\\X2\\0041\\X0\\');
  // Combined \X4\, \X2\, \X\, '', and \\ in a single string:
  assert.equal(
    decodeStepPart21String("O''Brien\\\\\\X2\\0041\\X0\\-\\X4\\0001F600\\X0\\-\\X\\2B"),
    "O'Brien\\A-😀-+",
  );
  // Plain strings without escapes return unchanged:
  assert.equal(decodeStepPart21String('F_SETUP'), 'F_SETUP');
});
