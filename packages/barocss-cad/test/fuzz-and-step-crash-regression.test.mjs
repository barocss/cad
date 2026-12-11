// Regression tests for crashes uncovered by the 10,000-seed kernel fuzzer (`fuzz-kernel.mjs`, M5.2)
// plus fast deterministic CI fuzz smoke guard.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BarocssError, importStep } from '../dist/index.js';
import { runKernelFuzzer } from '../scripts/fuzz-kernel.mjs';

test('M5.2 fuzzer regression (#3084/#4916): malformed STEP EDGE_CURVE with missing/non-ref attributes throws structured BarocssError, never TypeError', () => {
  const malformedEdgeStep = [
    'ISO-10303-21;',
    'HEADER;',
    'FILE_DESCRIPTION((\'fuzz\'),\'2;1\');',
    'FILE_NAME(\'bad.stp\',\'2026-12-12T00:00:00\',(\'\'),(\'\'),\'\',\'\',\'\');',
    'FILE_SCHEMA((\'AP242_MANAGED_MODEL_BASED_3D_ENGINEERING\'));',
    'ENDSEC;',
    'DATA;',
    '#1=CLOSED_SHELL(\'\',(#2));',
    '#2=ADVANCED_FACE(\'\',(#3),#4,.T.);',
    '#3=FACE_OUTER_BOUND(\'\',#5,.T.);',
    '#4=PLANE(\'\',#6);',
    '#5=EDGE_LOOP(\'\',(#7));',
    '#6=AXIS2_PLACEMENT_3D(\'\',#8,#9,#10);',
    '#7=ORIENTED_EDGE(\'\',*,*,#11,.T.);',
    '#8=CARTESIAN_POINT(\'\',(0.,0.,0.));',
    '#9=DIRECTION(\'\',(0.,0.,1.));',
    '#10=DIRECTION(\'\',(1.,0.,0.));',
    // Truncated EDGE_CURVE missing vertex/curve references (triggered TypeError in refNo)
    '#11=EDGE_CURVE(\'\',$,$,$,.T.);',
    '#12=MANIFOLD_SOLID_BREP(\'\',#1);',
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n');

  assert.throws(
    () => importStep(malformedEdgeStep),
    (err) => err instanceof BarocssError && !(err instanceof TypeError),
    'expected structured BarocssError on malformed STEP EDGE_CURVE',
  );
});

test('M5.2 fuzzer regression (#4148): malformed STEP DIRECTION with non-array or zero-length vector throws structured BarocssError, never TypeError', () => {
  const malformedDirStep = [
    'ISO-10303-21;',
    'HEADER;',
    'FILE_DESCRIPTION((\'fuzz\'),\'2;1\');',
    'FILE_NAME(\'bad-dir.stp\',\'2026-12-12T00:00:00\',(\'\'),(\'\'),\'\',\'\',\'\');',
    'FILE_SCHEMA((\'AP242_MANAGED_MODEL_BASED_3D_ENGINEERING\'));',
    'ENDSEC;',
    'DATA;',
    '#1=CLOSED_SHELL(\'\',(#2));',
    '#2=ADVANCED_FACE(\'\',(#3),#4,.T.);',
    '#3=FACE_OUTER_BOUND(\'\',#5,.T.);',
    '#4=PLANE(\'\',#6);',
    '#5=EDGE_LOOP(\'\',());',
    '#6=AXIS2_PLACEMENT_3D(\'\',#8,#9,#10);',
    '#8=CARTESIAN_POINT(\'\',(0.,0.,0.));',
    // Non-list DIRECTION argument (triggered `p.map is not a function` TypeError in dirOf)
    '#9=DIRECTION(\'\',$);',
    '#10=DIRECTION(\'\',(1.,0.,0.));',
    '#12=MANIFOLD_SOLID_BREP(\'\',#1);',
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n');

  assert.throws(
    () => importStep(malformedDirStep),
    (err) => err instanceof BarocssError && !(err instanceof TypeError),
    'expected structured BarocssError on non-list DIRECTION',
  );

  const zeroDirStep = malformedDirStep.replace("#9=DIRECTION('',$);", "#9=DIRECTION('',(0.,0.,0.));");
  assert.throws(
    () => importStep(zeroDirStep),
    (err) => err instanceof BarocssError && !(err instanceof TypeError),
    'expected structured BarocssError on zero-length DIRECTION',
  );
});

test('M5.2 deterministic kernel fuzzer passes fast CI slice (400 seeds: 0 crashes, 0 invalid B-Reps, 0 hangs)', () => {
  const res = runKernelFuzzer({ seeds: 400, seedOffset: 1, budgetMs: 1500 });
  assert.equal(res.uncaughtCrashes, 0, `unexpected uncaught crashes: ${JSON.stringify(res.failures)}`);
  assert.equal(res.invalidBreps, 0, `unexpected invalid B-Reps: ${JSON.stringify(res.failures)}`);
  assert.equal(res.hangs, 0, `unexpected hangs: ${JSON.stringify(res.failures)}`);
  assert.equal(res.passed, true);
  assert.ok(res.succeeded > 100);
  assert.ok(res.structuredRefusals > 100);
});
