import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart, exportStep, importStepWithReport, inspectStepPresentationLosses } from '../dist/index.js';

const stamp = '2026-12-04T00:00:00';
const doc = {
  format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
  features: [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 8] },
    { id: 'pad', kind: 'extrude', sketch: 's', height: 3 },
  ],
};
const box = () => exportStep(evaluateCadPart(doc).outputs[0], { timestamp: stamp, name: 'plate' });
const asAp242 = source => source.replace(/AUTOMOTIVE_DESIGN \{[^}]+\}/,
  'AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 1 1 4 }')
  .replace("'automotive_design',2000", "'ap242_managed_model_based_3d_engineering',2014")
  .replace('core data for automotive mechanical design processes', 'managed model based 3d engineering');

test('STEP import reports scoped layer/PMI metadata loss without replacing, applying or re-exporting it', () => {
  const source = asAp242(box());
  assert.match(source, /APPLICATION_PROTOCOL_DEFINITION\('international standard','ap242_managed_model_based_3d_engineering',2014,/);
  const ref = r => { const value = source.match(r)?.[1]; assert.ok(value); return value; };
  const id = Math.max(...[...source.matchAll(/^#(\d+)=/gm)].map(m => +m[1]));
  const body = ref(/^(#\d+)=MANIFOLD_SOLID_BREP\(/m);
  const top = ref(/^(#\d+)=ADVANCED_FACE\('pad\.top',/m);
  const anchor = ref(/^(#\d+)=PRODUCT_DEFINITION_SHAPE\(/m);
  const units = ref(/^(#\d+)=\(LENGTH_UNIT\(\)NAMED_UNIT\(\*\)SI_UNIT\(\.MILLI\.,\.METRE\.\)\);/m);
  const rep = ref(/^(#\d+)=ADVANCED_BREP_SHAPE_REPRESENTATION\(/m);
  const n = offset => '#' + (id + offset);
  const lines = [
    `${n(1)}=PRESENTATION_LAYER_ASSIGNMENT('Machined','',(${body},${top}));`,
    `${n(2)}=SHAPE_ASPECT('Top reference','',${anchor},.T.);`,
    `${n(3)}=GEOMETRIC_ITEM_SPECIFIC_USAGE('','',${n(2)},${rep},${top});`,
    `${n(4)}=DIMENSIONAL_SIZE(${n(2)},'width');`,
    `${n(5)}=MEASURE_WITH_UNIT(LENGTH_MEASURE(0.05),${units});`,
    `${n(6)}=(FLATNESS_TOLERANCE()GEOMETRIC_TOLERANCE('','',${n(5)},${n(2)}));`,
    // A named ordinary representation is not PMI.
    `${n(7)}=DESCRIPTIVE_REPRESENTATION_ITEM('note','PRESENTATION_LAYER_ASSIGNMENT DIMENSIONAL_SIZE');`,
  ];
  const input = source.replace(/ENDSEC;\nEND-ISO-10303-21;/, lines.join('\n') + '\nENDSEC;\nEND-ISO-10303-21;');
  // Test-side Part 21 links establish that the asserted entities are not string mentions.
  assert.ok(input.includes(`PRESENTATION_LAYER_ASSIGNMENT('Machined','',(${body},${top}))`));
  assert.ok(input.includes(`GEOMETRIC_ITEM_SPECIFIC_USAGE('','',${n(2)},${rep},${top})`));
  const baseline = importStepWithReport(source);
  const imported = importStepWithReport(input);
  assert.deepEqual(imported.presentationLosses, [
    { kind: 'presentation-layer', entity: id + 1, type: 'PRESENTATION_LAYER_ASSIGNMENT' },
    { kind: 'semantic-pmi', entity: id + 4, type: 'DIMENSIONAL_SIZE' },
    { kind: 'semantic-pmi', entity: id + 6, type: 'FLATNESS_TOLERANCE' },
  ]);
  assert.deepEqual(baseline.presentationLosses, []);
  assert.deepEqual(inspectStepPresentationLosses(input), { layers: 1, semanticPmi: 2 });
  assert.deepEqual(inspectStepPresentationLosses(source), { layers: 0, semanticPmi: 0 });
  assert.equal(checkBrep(imported.brep, { strict: true }).valid, true);
  assert.equal(imported.brep.bodies.length, 1);
  assert.ok(Math.abs(brepMassProperties(imported.brep, 1).volume - 240) < 1e-8);
  assert.equal(exportStep(imported.brep, { timestamp: stamp }), exportStep(baseline.brep, { timestamp: stamp }));
});

test('STEP presentation notices recognize comments between entity names and argument lists', () => {
  const source = asAp242(box());
  const id = Math.max(...Array.from(source.matchAll(/^#(\d+)=/gm), m => Number(m[1])));
  const body = source.match(/^(#\d+)=MANIFOLD_SOLID_BREP\(/m)?.[1];
  const product = source.match(/^(#\d+)=PRODUCT_DEFINITION_SHAPE\(/m)?.[1];
  assert.ok(body && product);
  const n = offset => '#' + (id + offset);
  const inject = records => source.replace(/ENDSEC;\nEND-ISO-10303-21;/, records.join('\n') + '\nENDSEC;\nEND-ISO-10303-21;');
  const commented = inject([
    `${n(1)}=PRESENTATION_LAYER_ASSIGNMENT/* line 1\nline 2 */ /* adjacent */('Inspection','',(${body}));`,
    `${n(2)}=SHAPE_ASPECT('Datum','',${product},.T.);`,
    `${n(3)}=DIMENSIONAL_SIZE /* dimensional annotation */(${n(2)},'width');`,
  ]);
  const decoys = inject([
    '/* PRESENTATION_LAYER_ASSIGNMENT( and DIMENSIONAL_SIZE( are not records */',
    `${n(1)}=DESCRIPTIVE_REPRESENTATION_ITEM('note','maker''s PRESENTATION_LAYER_ASSIGNMENT/* layer */( DIMENSIONAL_SIZE(');`,
  ]);
  const native = importStepWithReport(commented);
  assert.ok(Math.abs(brepMassProperties(native.brep, 1).volume - 240) < 1e-8);
  assert.deepEqual(native.presentationLosses.map(x => x.entity), [id + 1, id + 3]);
  assert.deepEqual(inspectStepPresentationLosses(commented), { layers: 1, semanticPmi: 1 });
  assert.deepEqual(inspectStepPresentationLosses(decoys), { layers: 0, semanticPmi: 0 });
});
