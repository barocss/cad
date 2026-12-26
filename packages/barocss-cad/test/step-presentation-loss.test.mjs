import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart, exportStep, importStepWithReport, inspectStepPresentationLosses } from '../dist/index.js';
import { makeThroughHolePlate } from './helpers/adversarial-fixtures.mjs';
import { verifyStepClosedShellManifold } from './helpers/step-manifold-verifier.mjs';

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

function buildCornerRPipeSweepPath(points3D, cornerR) {
  const n = points3D.length;
  const segLens = [];
  const segDirs = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = points3D[i + 1][0] - points3D[i][0];
    const dy = points3D[i + 1][1] - points3D[i][1];
    const dz = points3D[i + 1][2] - points3D[i][2];
    const d = Math.hypot(dx, dy, dz);
    segLens.push(d);
    segDirs.push([dx / d, dy / d, dz / d]);
  }
  const setbacks = new Array(n).fill(0);
  const corners = new Array(n).fill(null);
  for (let i = 1; i <= n - 2; i++) {
    const uIn = segDirs[i - 1];
    const uOut = segDirs[i];
    const cosT = Math.max(-1, Math.min(1, uIn[0] * uOut[0] + uIn[1] * uOut[1] + uIn[2] * uOut[2]));
    const theta = Math.acos(cosT);
    const d = cornerR * Math.tan(theta / 2);
    setbacks[i] = d;
    corners[i] = { theta, cosT, d, uIn, uOut };
  }
  const spans = [];
  for (let i = 0; i < n - 1; i++) {
    const dir = segDirs[i];
    const a = [
      points3D[i][0] + setbacks[i] * dir[0],
      points3D[i][1] + setbacks[i] * dir[1],
      points3D[i][2] + setbacks[i] * dir[2],
    ];
    const b = [
      points3D[i + 1][0] - setbacks[i + 1] * dir[0],
      points3D[i + 1][1] - setbacks[i + 1] * dir[1],
      points3D[i + 1][2] - setbacks[i + 1] * dir[2],
    ];
    const legLen = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    spans.push({
      p0: a,
      p1: [a[0] + (b[0] - a[0]) / 3, a[1] + (b[1] - a[1]) / 3, a[2] + (b[2] - a[2]) / 3],
      p2: [a[0] + (2 * (b[0] - a[0])) / 3, a[1] + (2 * (b[1] - a[1])) / 3, a[2] + (2 * (b[2] - a[2])) / 3],
      p3: b,
      w1: 1,
      w2: 1,
      spanWidth: legLen,
    });
    const c = corners[i + 1];
    if (c) {
      const pCorner = points3D[i + 1];
      const tEnd = [
        pCorner[0] + c.d * c.uOut[0],
        pCorner[1] + c.d * c.uOut[1],
        pCorner[2] + c.d * c.uOut[2],
      ];
      const wq = Math.cos(c.theta / 2);
      const denom = 1 + 2 * wq;
      const wElev = denom / 3;
      spans.push({
        p0: b,
        p1: [(b[0] + 2 * wq * pCorner[0]) / denom, (b[1] + 2 * wq * pCorner[1]) / denom, (b[2] + 2 * wq * pCorner[2]) / denom],
        p2: [(tEnd[0] + 2 * wq * pCorner[0]) / denom, (tEnd[1] + 2 * wq * pCorner[1]) / denom, (tEnd[2] + 2 * wq * pCorner[2]) / denom],
        p3: tEnd,
        w1: wElev,
        w2: wElev,
        spanWidth: 2 * cornerR * Math.sin(c.theta / 2),
      });
    }
  }
  const totalW = spans.reduce((s, sp) => s + sp.spanWidth, 0);
  const controlPoints = [spans[0].p0];
  const weights = [1];
  const knots = [0, 0, 0, 0];
  let acc = 0;
  for (let i = 0; i < spans.length; i++) {
    const sp = spans[i];
    controlPoints.push(sp.p1, sp.p2, sp.p3);
    weights.push(sp.w1, sp.w2, 1);
    acc += sp.spanWidth;
    if (i === spans.length - 1) knots.push(1, 1, 1, 1);
    else {
      const u = acc / totalW;
      knots.push(u, u, u);
    }
  }
  return { degree: 3, knots, controlPoints, weights };
}

test('STEP AP214 & AP242 CLOSED_SHELL EDGE_CURVE .T./.F. dual-use & head-to-tail loop manifold gate holds across all 7 B-Rep families', () => {
  const evalPartBrep = features =>
    evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features }).outputs[0];

  const pipeOut = evalPartBrep([
    { id: 'sec', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 2.5 },
    {
      id: 'pipe',
      kind: 'sweep-curve',
      sketch: 'sec',
      path: buildCornerRPipeSweepPath([[0, 0, 0], [40, 0, 0], [40, 30, 0], [40, 30, 25]], 8),
    },
  ]);
  assert.equal(pipeOut.representation, 'curved', 'U-shaped corner_r pipe must skin via trySmoothSweepSolid curved NURBS');

  const cases = [
    {
      label: 'prismatic box',
      brep: evalPartBrep([
        { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [24, 16] },
        { id: 'pad', kind: 'extrude', sketch: 's', height: 10 },
      ]).brep,
      expectedVol: 24 * 16 * 10,
      volRelTol: 1e-6,
    },
    {
      label: 'filleted rounded-box',
      brep: evalPartBrep([
        { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [24, 16] },
        { id: 'pad', kind: 'extrude', sketch: 's', height: 10 },
        { id: 'fil', kind: 'fillet', target: 'pad', edges: ['pad.side0|pad.top', 'pad.side1|pad.top'], radius: 2 },
      ]).brep,
      expectedVol: 24 * 16 * 10 - (4 - Math.PI) * (24 + 16) + 0, // strictly less than box
      volUpperOnly: 24 * 16 * 10,
    },
    {
      label: 'cylinder',
      brep: evalPartBrep([
        { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 9 },
        { id: 'cyl', kind: 'extrude', sketch: 's', height: 18 },
      ]).brep,
      expectedVol: Math.PI * 81 * 18,
      volRelTol: 1e-6,
    },
    {
      label: 'sphere',
      brep: evalPartBrep([
        {
          id: 's',
          kind: 'sketch',
          profile: 'loop',
          segments: [
            { kind: 'line', start: [0, -10], end: [0, 10] },
            { kind: 'arc', start: [0, 10], end: [0, -10], center: [0, 0], direction: 'cw' },
          ],
          plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        },
        { id: 'sph', kind: 'revolve', sketch: 's', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
      ]).brep,
      expectedVol: (4 / 3) * Math.PI * 1000,
      volRelTol: 1e-5,
    },
    {
      label: 'torus',
      brep: evalPartBrep([
        {
          id: 's',
          kind: 'sketch',
          profile: 'circle',
          center: [16, 0],
          radius: 4,
          plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        },
        { id: 'tor', kind: 'revolve', sketch: 's', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
      ]).brep,
      expectedVol: 2 * Math.PI * Math.PI * 16 * 16,
      volRelTol: 1e-5,
    },
    {
      label: 'boolean-subtracted holed plate',
      brep: makeThroughHolePlate(60, 40, 8, 6),
      expectedVol: (60 * 40 - Math.PI * 36) * 8,
      volRelTol: 1e-5,
    },
    {
      label: 'trySmoothSweepSolid U-shaped corner_r=8 pipe',
      brep: pipeOut.brep,
      expectedVol: Math.PI * 2.5 * 2.5 * (63 + 8 * Math.PI),
      volRelTol: 2e-3,
    },
  ];

  for (const item of cases) {
    assert.equal(checkBrep(item.brep, { strict: true }).valid, true, `${item.label} source B-Rep must pass strict check`);
    const vol = brepMassProperties(item.brep, 1).volume;
    if (item.volUpperOnly !== undefined) {
      assert.ok(vol > 0 && vol < item.volUpperOnly, `${item.label} volume ${vol} must be in (0, ${item.volUpperOnly})`);
    } else {
      assert.ok(
        Math.abs(vol - item.expectedVol) / item.expectedVol < item.volRelTol,
        `${item.label} volume ${vol} vs expected ${item.expectedVol}`,
      );
    }

    // 1. AP214 default export verification
    const stepAp214 = exportStep(item.brep, { timestamp: stamp, name: item.label.replace(/\s+/g, '_') });
    const rep214 = verifyStepClosedShellManifold(stepAp214);
    assert.equal(rep214.valid, true, `${item.label} AP214 STEP manifold gate failed: ${JSON.stringify(rep214)}`);
    assert.equal(rep214.closedShellCount, 1);
    assert.equal(rep214.danglingRefs.length, 0);
    assert.equal(rep214.openBoundaryEdges.length, 0);
    assert.equal(rep214.unbalancedEdges.length, 0);
    assert.equal(rep214.nonTwoManifoldEdges.length, 0);
    assert.equal(rep214.brokenLoops.length, 0);
    assert.equal(rep214.orientedEdgeCount, rep214.edgeCurveCount * 2, `${item.label} must have exact 2 ORIENTED_EDGEs per EDGE_CURVE`);

    // 2. AP242 coloured export verification
    const stepAp242 = exportStep(item.brep, {
      timestamp: stamp,
      name: item.label.replace(/\s+/g, '_'),
      surfaceColour: () => '#2563eb',
    });
    assert.match(stepAp242, /AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF/);
    const rep242 = verifyStepClosedShellManifold(stepAp242);
    assert.equal(rep242.valid, true, `${item.label} AP242 STEP manifold gate failed: ${JSON.stringify(rep242)}`);
  }

  // Negative self-tests: verifier deterministically catches every topological/reference corruption mode.
  const baseStep = exportStep(cases[0].brep, { timestamp: stamp, name: 'box_neg; #999999 ORIENTED_EDGE' });
  assert.equal(verifyStepClosedShellManifold(baseStep).valid, true, 'quoted decoy strings must not confuse STEP parser');

  // (a) Flip one ORIENTED_EDGE from .F. to .T. -> breaks 1 .T. + 1 .F. balance AND head-to-tail loop cycle
  const flippedSense = baseStep.replace(/(#\d+=ORIENTED_EDGE\([^;]*,)\.F\.(\);)/, '$1.T.$2');
  const flippedRep = verifyStepClosedShellManifold(flippedSense);
  assert.equal(flippedRep.valid, false);
  assert.ok(flippedRep.unbalancedEdges.length > 0, 'must detect .T./.F. sense imbalance');
  assert.ok(flippedRep.brokenLoops.length > 0, 'must detect broken head-to-tail vertex loop');

  // (b) Swap two non-adjacent edges inside an EDGE_LOOP while preserving .T./.F. counts -> breaks head-to-tail cycle only
  const swappedLoop = baseStep.replace(
    /(#\d+=EDGE_LOOP\('',\()(#\d+),(#\d+),(#\d+),(#\d+)(\)\);)/,
    '$1$2,$4,$3,$5$6',
  );
  const swappedRep = verifyStepClosedShellManifold(swappedLoop);
  assert.equal(swappedRep.valid, false);
  assert.equal(swappedRep.unbalancedEdges.length, 0, '.T./.F. counts stay balanced under edge permutation');
  assert.ok(swappedRep.brokenLoops.length > 0, 'must detect head-to-tail vertex discontinuity');

  // (c) Dangling #999999 entity reference inside EDGE_CURVE
  const danglingStep = baseStep.replace(/(#\d+=EDGE_CURVE\([^,]*,)(#\d+)/, '$1#999999');
  const danglingRep = verifyStepClosedShellManifold(danglingStep);
  assert.equal(danglingRep.valid, false);
  assert.ok(danglingRep.danglingRefs.some(d => d.ref === '#999999'), 'must detect dangling #999999 reference');

  // (d) Drop one ADVANCED_FACE from CLOSED_SHELL -> creates single-use open boundary edges
  const openShellStep = baseStep.replace(/(#\d+=CLOSED_SHELL\('',\()(#\d+),/, '$1');
  const openShellRep = verifyStepClosedShellManifold(openShellStep);
  assert.equal(openShellRep.valid, false);
  assert.ok(openShellRep.openBoundaryEdges.length > 0, 'must detect single-use open boundary EDGE_CURVEs');
});
