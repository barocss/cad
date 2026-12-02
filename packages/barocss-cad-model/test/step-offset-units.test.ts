import test from 'node:test';
import assert from 'node:assert/strict';
// Shared kernel fixture is JavaScript; this test adds no duplicate geometry factory.
// @ts-expect-error The test-only .mjs factory has no TypeScript declaration.
import { planeOffsetStep, cylinderOffsetStep, unsupportedOffsetStep } from '../../barocss-cad/test/step-offset-fixtures.mjs';
// @ts-expect-error The test-only .mjs factory has no TypeScript declaration.
import { coneAngleFixture, tetrahedronAngleFixture } from '../../barocss-cad/test/step-cone-angle-fixtures.mjs';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluatePart, partBreps } from '../src/engine/evaluate';
import { stepLengthUnit } from '../src/engine/stepUnits';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { brepMassProperties, brepSurfaceArea, checkBrep, importStepWithReport } from '@barocss/cad';

/** Reproduce the existing raw-STEP Open unit composition, without a UI mock. */
function imported(step: string): StudioDoc {
  const unit = stepLengthUnit(step);
  let doc = withNode(emptyDoc(), { kind: 'import', name: 'offset input', step });
  if (unit.to !== 1) doc = withNode(doc, { kind: 'scale', parent: { node: 0, side: 'solid' }, factor: unit.to, pivot: [0, 0, 0] });
  return doc;
}

test('STEP cone angle refusal survives Model lowering without modifying its source', () => {
  const valid = imported(coneAngleFixture('radian'));
  const invalid = imported(coneAngleFixture('degree', 1, true));
  const before = structuredClone(invalid);
  const ready = evaluatePart(valid, 1, 8, 'read');
  assert.ok(ready.ok);
  assert.equal(ready.bodies.length, 1);
  const refused = evaluatePart(invalid, 2, 8, 'read');
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.match(refused.error.detail, /CONICAL_SURFACE plane-angle unit is not supported/);
  assert.deepEqual(invalid, before);
});
function volumeNear(actual: number, expected: number) {
  const error = Math.abs(actual - expected);
  assert.ok(error <= 1e-5 && error / Math.abs(expected) <= 1e-9, JSON.stringify({ actual, expected, error }));
}
function accepted(doc: StudioDoc, expectedVolume: number, expectedBounds: number[]) {
  const result = evaluatePart(doc, 1);
  assert.ok(result.ok, result.ok ? '' : result.error.detail);
  assert.equal(result.bodies.length, 1);
  const body = result.bodies[0];
  volumeNear(body.volume!, expectedVolume);
  const actual = [...body.mesh.bounds.min, ...body.mesh.bounds.max];
  assert.ok(actual.every((value, axis) => Math.abs(value - expectedBounds[axis]) <= 1e-6), JSON.stringify(actual));
  const native = partBreps(doc);
  assert.equal(native.length, 1);
  assert.equal(checkBrep(native[0].brep, { strict: true }).valid, true);
  volumeNear(brepMassProperties(native[0].brep, 1).volume, expectedVolume);
  return native[0].brep;
}

for (const tessellated of [false, true]) test(`degree-declared ${tessellated ? 'tessellated' : 'planar'} STEP retains its scale in native files`, async () => {
  for (const cm of [false, true]) {
    const step = tetrahedronAngleFixture('degree', { tessellated, cm });
    const doc = imported(step);
    assert.equal(doc.nodes.length, cm ? 2 : 1);
    assert.ok(doc.nodes[0].kind === 'import');
    assert.equal(doc.nodes[0].step, step);
    if (cm) assert.deepEqual(doc.nodes[1], { id: 'n1', kind: 'scale', parent: { node: 0, side: 'solid' }, factor: 10, pivot: [0, 0, 0] });
    const read = await readStudioFile(encodeStudioFile(doc));
    assert.ok('doc' in read);
    assert.deepEqual(read.doc, doc);
    const bounds = [0, 0, 0, 4, 6, 8];
    assert.deepEqual(accepted(read.doc, 32, bounds), accepted(doc, 32, bounds));
  }
});

test('analytic plane OFFSET source remains exact and evaluates at its physical millimetre size', () => {
  const step = planeOffsetStep();
  const doc = imported(step);
  assert.equal(doc.nodes.length, 1);
  assert.ok(doc.nodes[0].kind === 'import');
  assert.equal(doc.nodes[0].step, step);
  const brep = accepted(doc, 24, [0, 0, 0, 4, 3, 2]);
  assert.equal(brep.faces.length, 6);
});

test('analytic cylinder OFFSET in centimetres uses exactly one scale node and its offset is scaled once', () => {
  const step = cylinderOffsetStep({ baseRadius: 1, distance: 0.2, height: 1, unit: 'cm' });
  const doc = imported(step);
  assert.deepEqual(stepLengthUnit(step), { name: 'centimetres', to: 10, declared: true });
  assert.equal(doc.nodes.length, 2);
  assert.ok(doc.nodes[0].kind === 'import');
  assert.equal(doc.nodes[0].step, step);
  assert.deepEqual(doc.nodes[1], { id: 'n1', kind: 'scale', parent: { node: 0, side: 'solid' }, factor: 10, pivot: [0, 0, 0] });
  const brep = accepted(doc, 1440 * Math.PI, [-12, -12, 0, 12, 12, 10]);
  assert.equal(brep.faces.length, 4, 'existing seam split keeps two wall faces and two caps');
});

test('advisory T/F/U does not reverse analytic cylinder offset distance', () => {
  for (const selfIntersect of ['T', 'F', 'U']) {
    const step = cylinderOffsetStep({ selfIntersect });
    accepted(imported(step), 1440 * Math.PI, [-12, -12, 0, 12, 12, 10]);
  }
});

test('native codec retains OFFSET STEP source and the existing unit scale without baking coordinates', async () => {
  const step = cylinderOffsetStep({ baseRadius: 1, distance: 0.2, height: 1, unit: 'cm' });
  const doc = imported(step);
  const read = await readStudioFile(encodeStudioFile(doc));
  assert.ok('doc' in read, JSON.stringify(read));
  assert.deepEqual(read.doc, doc);
  accepted(read.doc, 1440 * Math.PI, [-12, -12, 0, 12, 12, 10]);
});

test('unsupported OFFSET basis is an expected evaluation refusal and does not mutate accepted native input', () => {
  const doc = imported(cylinderOffsetStep());
  const before = structuredClone(doc);
  const result = evaluatePart(imported(unsupportedOffsetStep()), 2);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.match(result.error.detail, /OFFSET_SURFACE basis SURFACE_OF_LINEAR_EXTRUSION is not supported yet/);
    assert.doesNotMatch(result.error.detail, /unexpected kernel failure/i);
  }
  assert.deepEqual(doc, before);
  accepted(doc, 1440 * Math.PI, [-12, -12, 0, 12, 12, 10]);
});

test('nonbinding OFFSET cylinder refuses evaluation while the accepted scaled document remains unchanged', () => {
  const doc = imported(cylinderOffsetStep({ baseRadius: 1, distance: 0.2, height: 1, unit: 'cm' }));
  const before = structuredClone(doc);
  const mismatch = cylinderOffsetStep({ baseRadius: 10, distance: 3, boundaryRadius: 12 });
  const result = evaluatePart(imported(mismatch), 3);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.match(result.error.detail, /OFFSET_SURFACE edge.*is separated from its surface/);
    assert.doesNotMatch(result.error.detail, /unexpected kernel failure/i);
  }
  assert.deepEqual(doc, before);
  accepted(doc, 1440 * Math.PI, [-12, -12, 0, 12, 12, 10]);
});

test('Issue #804 cone offset (cm), torus offset, and NURBS offset preserve source bytes and native ownership in cad-model', async () => {
  // Centimetre nonzero cone offset: baseRadius=0.6 cm, distance=0.2 cm, height=1 cm, angle=atan(0.5)
  const angle = Math.atan(0.5), cosA = Math.cos(angle), tanA = 0.5;
  const r0Cm = 0.6 + 0.2 / cosA, r1Cm = r0Cm + 1 * tanA;
  const coneCmStep = [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');", "FILE_NAME('c.stp','',(''),(''),'','','');", "FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));", 'ENDSEC;', 'DATA;',
    "#1=CARTESIAN_POINT('',(0.,0.,0.));", "#2=DIRECTION('',(0.,0.,1.));", "#3=DIRECTION('',(1.,0.,0.));", "#4=AXIS2_PLACEMENT_3D('',#1,#2,#3);",
    `#5=CARTESIAN_POINT('',(${r0Cm},0.,0.));`, `#6=CARTESIAN_POINT('',(${r1Cm},0.,1.));`,
    "#7=VERTEX_POINT('',#5);", "#8=VERTEX_POINT('',#6);",
    `#9=CIRCLE('',#4,${r0Cm});`, "#10=CARTESIAN_POINT('',(0.,0.,1.));", "#11=AXIS2_PLACEMENT_3D('',#10,#2,#3);", `#12=CIRCLE('',#11,${r1Cm});`,
    "#13=DIRECTION('',(0.5,0.,1.));", "#14=VECTOR('',#13,1.);", "#15=LINE('',#5,#14);",
    "#16=EDGE_CURVE('',#7,#7,#9,.T.);", "#17=EDGE_CURVE('',#8,#8,#12,.T.);", "#18=EDGE_CURVE('',#7,#8,#15,.T.);",
    "#19=ORIENTED_EDGE('',*,*,#16,.T.);", "#20=ORIENTED_EDGE('',*,*,#18,.T.);", "#21=ORIENTED_EDGE('',*,*,#17,.F.);", "#22=ORIENTED_EDGE('',*,*,#18,.F.);",
    "#23=EDGE_LOOP('',(#19,#20,#21,#22));", "#24=FACE_OUTER_BOUND('',#23,.T.);",
    `#25=CONICAL_SURFACE('',#4,0.6,${angle});`, "#26=OFFSET_SURFACE('',#25,0.2,.F.);", "#27=ADVANCED_FACE('wall',(#24),#26,.T.);",
    "#28=EDGE_LOOP('',(#29));", "#29=ORIENTED_EDGE('',*,*,#17,.T.);", "#30=FACE_OUTER_BOUND('',#28,.T.);", "#31=PLANE('',#11);", "#32=ADVANCED_FACE('top',(#30),#31,.T.);",
    "#33=EDGE_LOOP('',(#34));", "#34=ORIENTED_EDGE('',*,*,#16,.F.);", "#35=FACE_OUTER_BOUND('',#33,.T.);", "#36=PLANE('',#4);", "#37=ADVANCED_FACE('bottom',(#35),#36,.F.);",
    "#38=CLOSED_SHELL('',(#27,#32,#37));", "#39=MANIFOLD_SOLID_BREP('cone_cm',#38);",
    '#40=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.CENTI.,.METRE.));', '#41=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));',
    "#42=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#40,#41))REPRESENTATION_CONTEXT('',''));",
    "#43=ADVANCED_BREP_SHAPE_REPRESENTATION('',#39,#42);",
    'ENDSEC;', 'END-ISO-10303-21;', '',
  ].join('\n');
  const coneDoc = imported(coneCmStep);
  assert.equal(coneDoc.nodes[0].kind === 'import' && coneDoc.nodes[0].step, coneCmStep);
  assert.equal(coneDoc.nodes.length, 2);
  const coneCodec = await readStudioFile(encodeStudioFile(coneDoc));
  assert.ok('doc' in coneCodec);
  assert.deepEqual(coneCodec.doc, coneDoc);
  const r0Mm = r0Cm * 10, r1Mm = r1Cm * 10;
  accepted(coneCodec.doc, (Math.PI * 10 / 3) * (r0Mm * r0Mm + r0Mm * r1Mm + r1Mm * r1Mm), [-r1Mm, -r1Mm, 0, r1Mm, r1Mm, 10]);

  // Torus offset (R=25, base r=3, distance=+2 -> r=5)
  const torusStep = [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');", "FILE_NAME('t.stp','',(''),(''),'','','');", "FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));", 'ENDSEC;', 'DATA;',
    "#1=CARTESIAN_POINT('',(0.,0.,0.));", "#2=DIRECTION('',(0.,0.,1.));", "#3=DIRECTION('',(1.,0.,0.));", "#4=AXIS2_PLACEMENT_3D('',#1,#2,#3);",
    "#5=CARTESIAN_POINT('',(30.,0.,0.));", "#6=VERTEX_POINT('',#5);", "#7=CIRCLE('',#4,30.);",
    "#8=CARTESIAN_POINT('',(25.,0.,0.));", "#9=DIRECTION('',(0.,-1.,0.));", "#10=AXIS2_PLACEMENT_3D('',#8,#9,#3);", "#11=CIRCLE('',#10,5.);",
    "#12=EDGE_CURVE('',#6,#6,#7,.T.);", "#13=EDGE_CURVE('',#6,#6,#11,.T.);",
    "#14=ORIENTED_EDGE('',*,*,#12,.T.);", "#15=ORIENTED_EDGE('',*,*,#13,.T.);", "#16=ORIENTED_EDGE('',*,*,#12,.F.);", "#17=ORIENTED_EDGE('',*,*,#13,.F.);",
    "#18=EDGE_LOOP('',(#14,#15,#16,#17));", "#19=FACE_OUTER_BOUND('',#18,.T.);",
    "#20=TOROIDAL_SURFACE('',#4,25.,3.);", "#21=OFFSET_SURFACE('',#20,2.,.F.);", "#22=ADVANCED_FACE('torus',(#19),#21,.T.);",
    "#23=CLOSED_SHELL('',(#22));", "#24=MANIFOLD_SOLID_BREP('torus_off',#23);",
    '#25=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));', "#26=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#25))REPRESENTATION_CONTEXT('',''));",
    "#27=ADVANCED_BREP_SHAPE_REPRESENTATION('',#24,#26);",
    'ENDSEC;', 'END-ISO-10303-21;', '',
  ].join('\n');
  const torDoc = imported(torusStep);
  assert.equal(torDoc.nodes[0].kind === 'import' && torDoc.nodes[0].step, torusStep);
  accepted(torDoc, 2 * Math.PI ** 2 * 25 * 25, [-30, -30, -5, 30, 30, 5]);

  // Flat-ish smooth NURBS OFFSET_SURFACE open shell with strict native check + disclosed exact: false
  const nurbsOpenStep = [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');", "FILE_NAME('n.stp','',(''),(''),'','','');", "FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));", 'ENDSEC;', 'DATA;',
    "#1=CARTESIAN_POINT('',(0.,0.,0.));", "#2=CARTESIAN_POINT('',(10.,0.,0.));", "#3=CARTESIAN_POINT('',(0.,10.,0.));", "#4=CARTESIAN_POINT('',(10.,10.,0.));",
    "#5=B_SPLINE_SURFACE_WITH_KNOTS('',1,1,((#1,#3),(#2,#4)),.UNSPECIFIED.,.F.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.);",
    "#6=OFFSET_SURFACE('',#5,2.,.F.);",
    "#7=CARTESIAN_POINT('',(0.,0.,2.));", "#8=CARTESIAN_POINT('',(10.,0.,2.));", "#9=CARTESIAN_POINT('',(10.,10.,2.));", "#10=CARTESIAN_POINT('',(0.,10.,2.));",
    "#11=VERTEX_POINT('',#7);", "#12=VERTEX_POINT('',#8);", "#13=VERTEX_POINT('',#9);", "#14=VERTEX_POINT('',#10);",
    "#15=B_SPLINE_CURVE_WITH_KNOTS('',1,(#7,#8),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.);",
    "#16=B_SPLINE_CURVE_WITH_KNOTS('',1,(#8,#9),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.);",
    "#17=B_SPLINE_CURVE_WITH_KNOTS('',1,(#9,#10),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.);",
    "#18=B_SPLINE_CURVE_WITH_KNOTS('',1,(#10,#7),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.);",
    "#19=EDGE_CURVE('',#11,#12,#15,.T.);", "#20=EDGE_CURVE('',#12,#13,#16,.T.);", "#21=EDGE_CURVE('',#13,#14,#17,.T.);", "#22=EDGE_CURVE('',#14,#11,#18,.T.);",
    "#23=ORIENTED_EDGE('',*,*,#19,.T.);", "#24=ORIENTED_EDGE('',*,*,#20,.T.);", "#25=ORIENTED_EDGE('',*,*,#21,.T.);", "#26=ORIENTED_EDGE('',*,*,#22,.T.);",
    "#27=EDGE_LOOP('',(#23,#24,#25,#26));", "#28=FACE_OUTER_BOUND('',#27,.T.);",
    "#29=ADVANCED_FACE('sheet_nurbs',(#28),#6,.T.);", "#30=OPEN_SHELL('',(#29));", "#31=SHELL_BASED_SURFACE_MODEL('nurbs_sheet',(#30));",
    '#32=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));', "#33=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#32))REPRESENTATION_CONTEXT('',''));",
    "#34=MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',#31,#33);",
    'ENDSEC;', 'END-ISO-10303-21;', '',
  ].join('\n');
  const nurbsReport = importStepWithReport(nurbsOpenStep);
  assert.equal(checkBrep(nurbsReport.brep, { strict: true }).valid, true);
  assert.equal(nurbsReport.offsetApproximations.length, 1);
  assert.equal(nurbsReport.offsetApproximations[0].exact, false);
  volumeNear(brepSurfaceArea(nurbsReport.brep), 100);
  const nurbsDoc = imported(nurbsOpenStep);
  assert.equal(nurbsDoc.nodes[0].kind === 'import' && nurbsDoc.nodes[0].step, nurbsOpenStep);
  const nurbsBreps = partBreps(nurbsDoc);
  assert.equal(nurbsBreps.length, 1);
  assert.equal(checkBrep(nurbsBreps[0].brep, { strict: true }).valid, true);
});
