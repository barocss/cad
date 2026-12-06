import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDocHingeCableRoute, setDocHingePoseAngle } from '../src/assembly';

function boxPart(min: [number, number], max: [number, number], height: number): StudioDoc {
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    min,
    max,
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height });
  return doc;
}

function makeHingedEnclosureDoc(includePinchTab = true): StudioDoc {
  const instances = [
    {
      id: 'housing',
      name: 'Stationary Housing',
      position: [24, -15, -4] as [number, number, number],
      rotation: [0, 0, 0] as [number, number, number],
      color: '#64748b',
      doc: boxPart([0, 0], [32, 30], 8),
    },
    {
      id: 'lid',
      name: 'Hinged Lid',
      position: [0, 0, -3] as [number, number, number],
      rotation: [0, 0, 0] as [number, number, number],
      color: '#3b82f6',
      doc: boxPart([-14, -4], [12, 4], 6),
    },
    ...(includePinchTab
      ? [{
          id: 'pinch_tab',
          name: 'Mid-Stroke Pinch Tab',
          position: [19.5, -0.25, -3] as [number, number, number],
          rotation: [0, 0, 0] as [number, number, number],
          color: '#ef4444',
          doc: boxPart([0, 0], [1.0, 0.5], 6),
        }]
      : []),
  ];
  return {
    ...emptyDoc(),
    parameters: {
      hingeCableCutLengthMM: 32,
      hingeCableRadiusMM: 1,
      hingeCableMinClearanceMM: 0.5,
      hingeCableMinDeg: -90,
      hingeCableMaxDeg: 90,
      hingeCableSampleCount: 19,
      hingeCableGuideRadiusMM: 12,
      hingeCableMinBendRadiusMM: 10,
      hingeFixedAnchorX: 30,
      hingeFixedAnchorY: 0,
      hingeFixedAnchorZ: 0,
      hingeMovingAnchorX: 10,
      hingeMovingAnchorY: 0,
      hingeMovingAnchorZ: 0,
      hingeActivePoseDeg: 0,
    },
    instances,
  };
}

test('#1534 Studio .bcad reopen: detects middle-pose pinch on real B-Rep enclosure while end poses pass, validates guide R=8 fail / R=12 pass, and fails closed if anchor occurrence removed', async () => {
  const doc = makeHingedEnclosureDoc(true);
  // Round-trip through fresh .bcad save & reopen before qualifying.
  const reopened = await readStudioFile(encodeStudioFile(doc));
  assert.ok('doc' in reopened, `reopen failed: ${JSON.stringify(reopened)}`);

  const report = evaluateDocHingeCableRoute(reopened.doc);
  assert.ok(report);
  assert.equal(report.qualified, false, 'mid-stroke pinch at 0° must fail qualification');
  assert.equal(report.poses[0].pass, true, '-90° end stop passes');
  assert.equal(report.poses[18].pass, true, '+90° end stop passes');
  assert.equal(report.limitingAngleDeg, 0);
  assert.equal(report.limitingWitness?.occurrenceId, 'pinch_tab');
  assert.ok(Math.abs(report.minUnusedLengthMM - 0.377223) < 1e-4);

  // Quarter-turn guide R=8 mm fails against 10 mm min; R=12 mm passes bend check.
  const guide8Report = evaluateDocHingeCableRoute(reopened.doc, { guideRadiusOverrideMM: 8 });
  assert.equal(guide8Report?.bendReport?.pass, false);
  const guide12Report = evaluateDocHingeCableRoute(reopened.doc, { guideRadiusOverrideMM: 12 });
  assert.equal(guide12Report?.bendReport?.pass, true);

  // Removing the pinch tab passes all 19 poses.
  const clearDoc = makeHingedEnclosureDoc(false);
  const clearOpened = await readStudioFile(encodeStudioFile(clearDoc));
  assert.ok('doc' in clearOpened);
  const clearReport = evaluateDocHingeCableRoute(clearOpened.doc);
  assert.equal(clearReport?.qualified, true);

  // Scrubbing live lid pose angle works cleanly.
  const posed = setDocHingePoseAngle(reopened.doc, -90);
  assert.equal(posed.instances?.find(i => i.id === 'lid')?.rotation[2], -90);

  // Removing moving anchor occurrence ('lid') fails closed.
  const missingLid = { ...clearDoc, instances: [...clearDoc.instances!.filter(i => i.id !== 'lid'), { ...clearDoc.instances![0], id: 'other' }] };
  const missingReport = evaluateDocHingeCableRoute(missingLid);
  assert.equal(missingReport?.qualified, false);
});
