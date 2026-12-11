import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, prefixDoc, rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { readStudioDoc } from '../src/engine/migrate';
import { evaluateDoc } from '../src/engine/evaluate';
import { isRefusal } from '../src/engine/refusal';
import {
  addParameters,
  applyParameterBatch,
  buildParameterUsedByIndex,
  evaluateParameterExpressions,
  filterParametersByQuery,
  findParameterUsages,
  removeParameter,
  renameParameter,
  setParameterExpression,
  syncParameterDrivenExpressions,
  withParameters,
} from '../src/engine/parameters';

function sampleParametricBracket(): StudioDoc {
  // Base sketch (node 0) uses W directly and H transitively; extrude (node 1) uses RibH transitively; hole (node 2) uses Gap.
  let doc: StudioDoc = {
    ...rectanglePart(40, 20, 22),
    parameters: { W: 40, H: 20, RibH: 22, Gap: 3 },
    parameterExpressions: {
      H: 'W * 0.5',
      RibH: 'H + 2',
    },
  };
  doc = {
    ...doc,
    nodes: [
      { kind: 'sketch', id: 'n0', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'W' }, { parameter: 'H' }] },
      { kind: 'extrude', id: 'n1', sketch: 0, height: { parameter: 'RibH' } },
    ],
  };
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [10, 10], radius: { expr: 'Gap / 2' } });
  doc = prefixDoc(doc, doc.nodes.length);
  const evalRes = evaluateDoc(doc, doc.nodes.length);
  assert.ok(evalRes.ok, evalRes.ok ? '' : JSON.stringify(evalRes.error));
  return doc;
}

test('findParameterUsages: separates direct vs transitive readers across parameters, sketches, and features', () => {
  const doc = sampleParametricBracket();
  const reportW = findParameterUsages(doc, 'W');

  assert.equal(reportW.parameter, 'W');
  assert.equal(reportW.hasCycle, false);

  // Direct readers of W: reading parameter H and Sketch 1 (field `max[0]`)
  assert.deepEqual(reportW.direct.map(r => r.kind).sort(), ['parameter', 'sketch']);
  const directParamH = reportW.direct.find(r => r.kind === 'parameter');
  assert.equal(directParamH?.name, 'H');
  assert.equal(directParamH?.expression, 'W * 0.5');
  assert.deepEqual(directParamH?.via, []);

  const directSketch = reportW.direct.find(r => r.kind === 'sketch');
  assert.equal(directSketch?.nodeIndex, 0);
  assert.deepEqual(directSketch?.fields, ['max[0]']);
  assert.ok((directSketch?.affectedBodyKeys ?? []).length >= 1, 'sketch reader maps to owning downstream bodyKey');

  // Transitive readers of W: RibH (via H), Sketch 1 field `max[1]` (via H), Extrude 2 (via H -> RibH)
  const transRib = reportW.transitive.find(r => r.kind === 'parameter' && r.name === 'RibH');
  assert.ok(transRib, 'RibH should be a transitive reading parameter');
  assert.deepEqual(transRib.via, ['H']);

  const transSketch = reportW.transitive.find(r => r.kind === 'sketch');
  assert.ok(transSketch, 'Sketch reading derived param H should appear as transitive reader');
  assert.deepEqual(transSketch.via, ['H']);
  assert.deepEqual(transSketch.fields, ['max[1]']);

  const transExtrude = reportW.transitive.find(r => r.kind === 'feature' && r.nodeIndex === 1);
  assert.ok(transExtrude, 'Extrude reading RibH should appear as transitive reader of W');
  assert.deepEqual(transExtrude.via, ['H', 'RibH']);
  assert.deepEqual(transExtrude.fields, ['height']);

  assert.deepEqual(reportW.readingParameters, ['H', 'RibH']);
  assert.deepEqual(reportW.affectedNodeIndices, [0, 1]);
  assert.ok(reportW.affectedBodyKeys.length >= 1);

  // Gap is read directly by Hole (node 2) via scaled/expression radius
  const reportGap = findParameterUsages(doc, 'Gap');
  assert.equal(reportGap.direct.length, 1);
  assert.equal(reportGap.direct[0].kind, 'feature');
  assert.equal(reportGap.direct[0].nodeIndex, 2);
  assert.equal(reportGap.transitive.length, 0);
});

test('buildParameterUsedByIndex: indexes assembly, mate, cut, pattern, joint, robot, and frame-section readers while isolating child part scope', () => {
  const childPart: StudioDoc = {
    ...rectanglePart(15, 10, 5),
    parameters: { W: 99 },
    nodes: [
      { kind: 'sketch', id: 'c0', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'W' }, 10] },
      { kind: 'extrude', id: 'c1', sketch: 0, height: 5 },
    ],
  };

  const doc: StudioDoc = {
    ...emptyDoc(),
    parameters: { BaseLen: 50, HalfLen: 25, SwingDeg: 30, W: 10 },
    parameterExpressions: { HalfLen: 'BaseLen / 2' },
    frames: {
      version: 1,
      sections: [
        {
          id: 'tube1',
          section: { kind: 'rectangle', name: 'Frame', w: { parameter: 'HalfLen' }, h: 20 } as never,
        },
      ],
    },
    instances: [
      {
        id: 'arm',
        name: 'Arm',
        doc: childPart,
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        joints: { shoulder: 30, reach: 25 },
        jointExpressions: {
          shoulder: 'SwingDeg',
          reach: 'HalfLen + 5',
        },
        expressions: {
          'position[0]': 'BaseLen * 2',
        },
      },
    ],
    mates: [
      {
        id: 'm1',
        kind: 'distance',
        a: { part: 'arm', face: 'n1.top' },
        b: { part: 'ground', face: 'top' },
        distance: 27,
        expressions: { distance: 'HalfLen + 2' },
      },
    ],
    assemblyCuts: [
      {
        id: 'cut1',
        profile: { kind: 'circle', radius: 5 },
        at: [0, 0, 0],
        dir: [0, 0, 1],
        depth: 10,
        targets: ['arm'],
        expressions: { depth: 'BaseLen * 0.25' },
      },
    ],
    instancePatterns: [
      {
        id: 'pat1',
        seed: 'arm',
        kind: 'linear',
        dir: [1, 0, 0],
        spacing: 50,
        count: 3,
        expressions: { spacing: 'BaseLen' },
      },
    ],
    robot: {
      version: 1,
      joints: {
        wrist: { lower: -30, upper: 30, expressions: { upper: 'SwingDeg * 2' } },
      },
    },
  };

  const index = buildParameterUsedByIndex(doc);
  const base = index.BaseLen;
  assert.ok(base);

  // Direct on BaseLen: HalfLen (param), Instance Arm (`position[0]`), AssemblyCut cut1 (`depth`), Pattern pat1 (`spacing`)
  assert.ok(base.direct.some(r => r.kind === 'parameter' && r.name === 'HalfLen'));
  assert.ok(base.direct.some(r => r.kind === 'assembly' && r.instanceId === 'arm' && r.fields.includes('position[0]')));
  assert.ok(base.direct.some(r => r.kind === 'assembly' && r.cutId === 'cut1' && r.fields.includes('depth')));
  assert.ok(base.direct.some(r => r.kind === 'assembly' && r.patternId === 'pat1' && r.fields.includes('spacing')));

  // Transitive on BaseLen via HalfLen: joint `arm.reach`, mate `m1`, frame-section `tube1`
  assert.ok(base.transitive.some(r => r.kind === 'joint' && r.instanceId === 'arm' && r.fields.includes('joints.reach')));
  assert.ok(base.transitive.some(r => r.kind === 'assembly' && r.mateId === 'm1' && r.fields.includes('distance')));
  assert.ok(base.transitive.some(r => r.kind === 'frame-section' && r.name === 'tube1'));

  assert.deepEqual(base.affectedInstanceIds, ['arm']);

  // Direct joint & robot expressions for SwingDeg
  const swing = index.SwingDeg;
  assert.ok(swing.direct.some(r => r.kind === 'joint' && r.instanceId === 'arm' && r.fields.includes('joints.shoulder')));
  assert.ok(swing.direct.some(r => r.kind === 'joint' && r.name === 'robot.wrist'));

  // Child part's own scoped `W` must NOT leak into root parameter `W`
  assert.equal(index.W.all.length, 0);
});

test('cycles and expression evaluation: detects cycles cleanly and refuses cyclic edits with PARAMETER_CYCLE', () => {
  const cyclicDoc: StudioDoc = {
    ...emptyDoc(),
    parameters: { A: 10, B: 20 },
    parameterExpressions: { A: 'B + 1', B: 'A + 1' },
  };
  const reportA = findParameterUsages(cyclicDoc, 'A');
  assert.equal(reportA.hasCycle, true);
  assert.equal(reportA.readingParameters.includes('B'), true);

  assert.throws(
    () => evaluateParameterExpressions({ A: 10, B: 20 }, { A: 'B + 1', B: 'A + 1' }),
    err => isRefusal(err, 'PARAMETER_CYCLE'),
  );

  let doc = setParameterExpression(
    { ...emptyDoc(), parameters: { A: 10, B: 20 }, parameterExpressions: { B: 'A * 2' } },
    'A',
    '15',
  );
  assert.equal(doc.parameters.A, 15);
  assert.equal(doc.parameters.B, 30);

  assert.throws(
    () => setParameterExpression(doc, 'A', 'B + 1'),
    err => isRefusal(err, 'PARAMETER_CYCLE'),
  );

  // readStudioDoc rejects cyclic parameterExpressions on load
  const loaded = readStudioDoc(JSON.stringify({
    ...emptyDoc(),
    parameters: { A: 10, B: 20 },
    parameterExpressions: { A: 'B + 1', B: 'A + 1' },
  }));
  assert.ok('error' in loaded);
  assert.match(loaded.error, /PARAMETER_CYCLE|Circular/i);
});

test('withParameters, applyParameterBatch, renameParameter, removeParameter, and readStudioDoc propagate derived and assembly expressions', () => {
  let doc: StudioDoc = {
    ...rectanglePart(40, 20, 10),
    parameters: { W: 40, H: 20, Rib: 22 },
    parameterExpressions: { H: 'W * 0.5', Rib: 'H + 2' },
    instances: [
      {
        id: 'door',
        name: 'Door',
        doc: emptyDoc(),
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        joints: { slide: 20 },
        jointExpressions: { slide: 'H' },
      },
    ],
    mates: [
      {
        id: 'm1',
        kind: 'distance',
        a: { part: 'door', face: 'n1.front' },
        b: { part: 'ground', face: 'front' },
        distance: 22,
        expressions: { distance: 'Rib' },
      },
    ],
  };

  // Batch edit updating W numerically and setting an expression on another param atomically
  doc = addParameters(doc, { Extra: 0 });
  doc = applyParameterBatch(doc, {
    values: { W: 60 },
    expressions: { Extra: 'Rib * 2' },
  });
  assert.equal(doc.parameters.W, 60);
  assert.equal(doc.parameters.H, 30);
  assert.equal(doc.parameters.Rib, 32);
  assert.equal(doc.parameters.Extra, 64);
  assert.equal(doc.instances![0].joints!.slide, 30);
  assert.equal(doc.mates![0].distance, 32);

  // Roundtrip through readStudioDoc
  const loaded = readStudioDoc(JSON.stringify(doc));
  assert.ok('doc' in loaded);
  assert.deepEqual(loaded.doc.parameterExpressions, doc.parameterExpressions);

  // Rename W -> Width updates formulas everywhere
  const renamed = renameParameter(doc, 'W', 'Width');
  assert.equal(renamed.parameterExpressions?.H, 'Width * 0.5');
  assert.equal(renamed.parameters.Width, 60);
  assert.equal(withParameters(renamed, { Width: 80 }).parameters.H, 40);

  // Remove H substitutes value 30 into Rib and joint expression
  const removed = removeParameter(doc, 'H');
  assert.equal(removed.parameters.H, undefined);
  assert.equal(removed.parameterExpressions?.H, undefined);
  const synced = syncParameterDrivenExpressions(removed);
  assert.equal(synced.parameters.Rib, 32);
  assert.equal(findParameterUsages(removed, 'H').all.length, 0);
});

test('filterParametersByQuery: expression-aware filtering matches names and referencing parameters', () => {
  const doc: StudioDoc = {
    ...emptyDoc(),
    parameters: { W: 40, H: 20, RibH: 22, Wall: 3 },
    parameterExpressions: { H: 'W * 0.5', RibH: 'H + 2' },
  };
  const matchesW = filterParametersByQuery(doc, 'W');
  // Matches W (name), H (expr reads W), RibH (expr reads H <- W), Wall (name contains 'W')!
  assert.deepEqual(matchesW.map(m => m.name), ['W', 'H', 'RibH', 'Wall']);
  assert.equal(matchesW.find(m => m.name === 'H')?.matchedByExpression, true);
  assert.deepEqual(matchesW.find(m => m.name === 'RibH')?.matchedVia, ['W']);

  const doc2: StudioDoc = {
    ...emptyDoc(),
    parameters: { BaseWidth: 40, HalfHeight: 20, Flange: 22, Chamfer: 3 },
    parameterExpressions: { HalfHeight: 'BaseWidth * 0.5', Flange: 'HalfHeight + 2' },
  };
  const matchesBase = filterParametersByQuery(doc2, 'BaseWidth');
  assert.deepEqual(matchesBase.map(m => m.name), ['BaseWidth', 'HalfHeight', 'Flange']);
  assert.equal(matchesBase.find(m => m.name === 'BaseWidth')?.matchedByName, true);
  assert.equal(matchesBase.find(m => m.name === 'HalfHeight')?.matchedByExpression, true);
  assert.equal(matchesBase.find(m => m.name === 'Flange')?.matchedByExpression, true);
});
