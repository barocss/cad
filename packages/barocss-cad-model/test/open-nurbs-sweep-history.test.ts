import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, checkBrep, evaluateCadPart } from '@barocss/cad';
import { editFields } from '../src/app/editFields';
import {
  sweepCurveCommand, sweepRepresentationLabel,
} from '../src/app/profileCommands';
import type { Ctx } from '../src/app/commands';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { emptyDirect, importSource } from '../src/engine/direct';
import { loadDirect } from '../src/engine/directModule';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { friendly } from '../src/engine/errors';
import { partSnapshot, toPartDocument } from '../src/engine/part';

function nurbsSource(name: string, degree: number, knots: number[], points: [number, number, number][], weights: number[]) {
  const pts = points.map(p => `[${p.join(',')}]`).join(',');
  return `@model ${name} { version: 0; length-unit: mm; @curve #rail { type: nurbs; degree: ${degree}; knots: [${knots.join(',')}]; control-points: [${pts}]; weights: [${weights.join(',')}]; } }`;
}

// 10 x 6 mm rounded rectangle (8 segments: 4 lines + 4 R2 quarter arcs, non-dyadic UV)
const roundedRectSegments = [
  { kind: 'line' as const, start: [-3, -3] as [number, number] },
  { kind: 'arc' as const, start: [3, -3] as [number, number], center: [3, -1] as [number, number], direction: 'ccw' as const },
  { kind: 'line' as const, start: [5, -1] as [number, number] },
  { kind: 'arc' as const, start: [5, 1] as [number, number], center: [3, 1] as [number, number], direction: 'ccw' as const },
  { kind: 'line' as const, start: [3, 3] as [number, number] },
  { kind: 'arc' as const, start: [-3, 3] as [number, number], center: [-3, 1] as [number, number], direction: 'ccw' as const },
  { kind: 'line' as const, start: [-5, 1] as [number, number] },
  { kind: 'arc' as const, start: [-5, -1] as [number, number], center: [-3, -1] as [number, number], direction: 'ccw' as const },
];

const fiveSpanRail = {
  degree: 3,
  knots: [0, 0, 0, 0, 4, 8, 12, 16, 20, 20, 20, 20],
  controlPoints: [
    [0, 0, 0], [20, 0, 0], [40, 3, 1], [60, 7, 4],
    [80, 12, 8], [100, 17, 13], [120, 23, 18], [140, 28, 24],
  ] as [number, number, number][],
  weights: [1, 15 / 16, 17 / 16, 1, 31 / 32, 33 / 32, 1, 1],
};

const deg4Rail = {
  degree: 4,
  knots: [0, 0, 0, 0, 0, 10, 10, 10, 10, 10],
  controlPoints: [[0, 0, 0], [25, 0, 0], [50, 4, 2], [75, 10, 6], [100, 16, 12]] as [number, number, number][],
  weights: [1, 17 / 16, 1, 15 / 16, 1],
};

const turnBackRail = {
  degree: 3,
  knots: [0, 0, 0, 0, 3, 6, 9, 12, 15, 15, 15, 15],
  controlPoints: [
    [0, 0, 0], [10, 0, 0], [25, 4, 0], [38, 18, 2],
    [30, 38, 5], [14, 48, 7], [0, 48, 9], [-12, 46, 11],
  ] as [number, number, number][],
  weights: [1, 15 / 16, 17 / 16, 1, 1, 1, 1, 1],
};

test('representation labels admit open degree 3–5 NURBS rails and friendly error messages cover open sweep refusals', () => {
  assert.equal(sweepRepresentationLabel('exact', fiveSpanRail), 'Fitted open path');
  assert.equal(sweepRepresentationLabel('exact', deg4Rail), 'Fitted open path');
  assert.equal(sweepRepresentationLabel('exact', {
    degree: 5, knots: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1],
    controlPoints: [[0, 0, 0], [1, 0, 0], [2, 1, 0], [3, 2, 1], [4, 3, 2], [5, 4, 3]],
    weights: [1, 1, 1, 1, 1, 1],
  }), 'Fitted open path');
  assert.equal(friendly('[OPEN_SWEEP_RAIL] bad').title, 'This rail cannot form a fitted Sweep');
  assert.equal(friendly('[OPEN_SWEEP_PROFILE] bad').title, 'This section cannot form a fitted Sweep');
});

test('mixed line-and-arc Sweep builds, edits path in History, refuses invalid rails, and survives Save/Open', async () => {
  await loadDirect();
  let direct = emptyDirect();
  direct = importSource(direct, nurbsSource('rail5', fiveSpanRail.degree, fiveSpanRail.knots, fiveSpanRail.controlPoints, fiveSpanRail.weights), 'Five-span rational');
  direct = importSource(direct, nurbsSource('rail4', deg4Rail.degree, deg4Rail.knots, deg4Rail.controlPoints, deg4Rail.weights), 'Quartic rational');
  direct = importSource(direct, nurbsSource('bad', turnBackRail.degree, turnBackRail.knots, turnBackRail.controlPoints, turnBackRail.weights), 'Turn-back rail');

  const seed: StudioDoc = withNode({ ...emptyDoc(), direct }, {
    kind: 'sketch',
    profile: 'loop',
    plane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
    segments: roundedRectSegments,
  });

  const [rail5Obj, rail4Obj, badObj] = seed.direct!.objects;
  const createCtx: Ctx = {
    doc: seed,
    bodies: [],
    selection: { bodies: [], faces: [], edges: [], sketches: [0] },
    direct: [rail5Obj.id],
  };
  assert.equal(sweepCurveCommand.available(createCtx).ok, true);
  const created = sweepCurveCommand.build!(createCtx, { representation: 'exact' });
  const snap1 = evaluateCadPart(toPartDocument(created));
  assert.equal(snap1.outputs.length, 1);
  const out1 = snap1.outputs[0];
  assert.equal(checkBrep(out1.brep, { strict: true }).valid, true);
  assert.ok(out1.sweepFit && out1.sweepFit.sampledDeviationMM <= out1.sweepFit.fitTargetMM);
  const vol1 = brepMassProperties(out1.brep, 1).volume;
  assert.ok(vol1 > 8000 && vol1 < 8500, `unexpected 5-span rounded-rect volume ${vol1}`);

  // History edit: swap path from Five-span rational to Quartic rational via editFields.
  const fields = editFields(created.nodes, 1, created.parameters, undefined, { doc: created });
  const pathField = fields.find(field => field.key === 'sweepOpenPath');
  assert.ok(pathField && pathField.kind === 'choice');
  assert.equal(pathField.get(created.nodes), '');
  assert.ok(pathField.options.some(option => option.value === rail4Obj.id));

  const editedNodes = pathField.set(created.nodes, rail4Obj.id);
  const edited: StudioDoc = { ...created, nodes: editedNodes };
  assert.equal(pathField.get(edited.nodes), rail4Obj.id);

  // Evaluate edited document and verify strict B-rep + quartic volume.
  const snap2 = partSnapshot(edited);
  assert.equal(snap2.outputs.length, 1);
  const out2 = snap2.outputs[0];
  assert.equal(checkBrep(out2.brep, { strict: true }).valid, true);
  assert.ok(out2.sweepFit && out2.sweepFit.sampledDeviationMM <= out2.sweepFit.fitTargetMM);
  const vol2 = brepMassProperties(out2.brep, 1).volume;
  assert.ok(vol2 > 5500 && vol2 < 6100, `unexpected quartic rounded-rect volume ${vol2}`);

  // History edit to turn-back rail refuses cleanly without mutating edited doc.
  const badNodes = pathField.set(created.nodes, badObj.id);
  assert.throws(() => partSnapshot({ ...created, nodes: badNodes }), /OPEN_SWEEP_CLEARANCE/);

  // Save + fresh Open preserves document, B-rep, and fit report identically.
  const opened = await readStudioFile(encodeStudioFile(edited));
  assert.ok('doc' in opened);
  assert.deepEqual(opened.doc, JSON.parse(JSON.stringify(edited)));
  const reopenedOut = partSnapshot(opened.doc).outputs[0];
  assert.deepEqual(reopenedOut.brep, out2.brep);
  assert.deepEqual(reopenedOut.sweepFit, out2.sweepFit);
});
