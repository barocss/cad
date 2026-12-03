import test from 'node:test';
import assert from 'node:assert/strict';
import { commandById } from '@barocss/cad-model/app';
import { encodeStudioFile, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  applyDiagnosticSafeRepairToNode,
  resolveFeatureDiagnostic,
} from '../src/app/featureDiagnostic';
import { failedFeatureText } from '../src/app/failedFeature';
import { readDocumentFile } from '../src/files/documentFile';
import { iconFor } from '../src/ui/featureIcon';

const lStock: StudioDoc = {
  format: 'barocss-cad-model',
  schema: 3,
  units: 'mm',
  parameters: {},
  nextId: 2,
  nodes: [
    { id: 'n0', kind: 'sketch', profile: 'polygon', points: [[0, 0], [40, 0], [40, 10], [10, 10], [10, 30], [0, 30]] },
    { id: 'n1', kind: 'extrude', sketch: 0, height: 20 },
  ],
  outputs: { b1: { node: 1, side: 'solid' } },
};

const shellCommand = commandById('shell')!;

test('Studio file transport, icons, failure labels, and safe repairs recognize shell-corner v1', async () => {
  const evalStock = evaluateDoc(lStock, 1);
  assert.ok(evalStock.ok);
  const ctx = { doc: lStock, bodies: evalStock.bodies, selection: { bodies: [0], faces: [], edges: [] } };
  const sharpDoc = shellCommand.build!(ctx, { ...shellCommand.defaults!(ctx), join: 'sharp' });
  const sharpNode = sharpDoc.nodes[2];
  assert.equal(sharpNode.kind, 'shell-corner');
  assert.equal(iconFor(sharpNode), 'cad-shell');

  // Previewing shell-corner shows no missing-history error in failedFeatureText, while committed n2 labels cleanly.
  assert.equal(failedFeatureText('n2', sharpDoc.nodes, lStock.nodes), undefined);
  assert.equal(failedFeatureText('n2', sharpDoc.nodes, sharpDoc.nodes), 'Shell 2 mm (n2)');

  // Diagnostic and deterministic safe-limit repair preserve shell-corner kind, version, and join.
  const diag = resolveFeatureDiagnostic({
    error: {
      title: 'The wall is too thick',
      hint: 'Enter Wall less than 5 mm to keep the cavity open inside the L shape.',
      detail: 'Shell join wall thickness exceeds safe cavity clearance. Safe max: 4.5 mm.',
      code: 'PARAMETER',
      feature: 'n2',
      diagnostic: {
        diagnosticCode: 'SHELL_WALL_COLLAPSE',
        entityIds: ['n1.side0'],
        measured: 5,
        limit: 4.5,
        unit: 'mm',
      },
    },
    bodies: evalStock.bodies,
    commandId: 'shell',
    featureIndex: 2,
    node: { ...sharpNode, thickness: 5 },
    origin: 'history',
  });
  assert.equal(diag.family, 'shell');
  assert.ok(diag.safeRepair);
  assert.equal(diag.safeRepair?.fieldKey, 'thickness');
  assert.equal(diag.safeRepair?.value, 4.5);
  const repaired = applyDiagnosticSafeRepairToNode({ ...sharpNode, thickness: 5 }, diag.safeRepair!);
  assert.ok(repaired && repaired.kind === 'shell-corner' && repaired.version === 1 && repaired.join === 'sharp');
  assert.equal(repaired.thickness, diag.safeRepair!.value);

  // readDocumentFile round-trips saved shell-corner bytes with empty notes (accepted state).
  const bytes = encodeStudioFile(sharpDoc);
  const file = new File([Buffer.from(bytes)], 'closed-l-sharp.bcad', { type: 'application/json' });
  const opened = await readDocumentFile(file, () => true);
  assert.ok(opened && 'doc' in opened);
  assert.deepEqual(opened.notes, []);
  assert.deepEqual(opened.doc, sharpDoc);

  // Opening a newer shell-corner version produces an actionable refusal via readDocumentFile.
  const newerBytes = new TextEncoder().encode(JSON.stringify({
    ...sharpDoc,
    nodes: [sharpDoc.nodes[0], sharpDoc.nodes[1], { ...sharpNode, version: 99 }],
  }));
  const newerFile = new File([Buffer.from(newerBytes)], 'future-shell-corner.bcad', { type: 'application/json' });
  const refused = await readDocumentFile(newerFile, () => true);
  assert.ok(refused && 'error' in refused);
  assert.match(refused.error, /version 99.*requires a newer cad-studio/i);

  // Pre-guard D2107 file (shell + join) opens with an upgrade note and protects re-saves.
  const legacyD2107 = withNode(lStock, { kind: 'shell', parent: { node: 1, side: 'solid' }, thickness: 2, open: [], join: 'sharp' });
  const legacyFile = new File([Buffer.from(JSON.stringify(legacyD2107))], 'legacy-d2107.bcad', { type: 'application/json' });
  const upgraded = await readDocumentFile(legacyFile, () => true);
  assert.ok(upgraded && 'doc' in upgraded);
  assert.equal(upgraded.notes.length, 1);
  assert.equal(upgraded.doc.nodes[2].kind, 'shell-corner');
});
