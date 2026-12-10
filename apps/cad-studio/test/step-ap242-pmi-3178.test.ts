import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDoc, withNode } from '@barocss/cad-model/doc';
import {
  listActivePmiFaces,
  runActiveDocAp242PmiAudit,
} from '../src/ui/stepAp242PmiPanelModel';

test('Live Active-Doc STEP AP242 Semantic PMI & Named UCS (#3178): exports AP242 & passes round-trip verification', () => {
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    min: [0, 0],
    max: [50, 30],
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 12 });

  const faces = listActivePmiFaces(doc);
  assert.ok(faces.length >= 6);

  const audit = runActiveDocAp242PmiAudit(doc, {
    targetFaceId: faces[0].faceId,
    toleranceMM: 0.025,
    datumName: 'Datum A Flatness',
    includeNamedUcs: true,
  });

  assert.equal(audit.valid, true, audit.error ?? '');
  assert.equal(audit.isAp242, true);
  assert.equal(audit.verified, true, audit.verification?.mismatches.join('; '));
  assert.equal(audit.boundFaceCount, 1);
  assert.equal(audit.ucsCount, 1);
  assert.ok(audit.stepBytes > 1000);
  assert.ok(audit.stepText.includes('FLATNESS_TOLERANCE'));
  assert.ok(audit.stepText.includes('DATUM_A_UCS'));
});
