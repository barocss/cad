import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, analyticOfFace, type Brep } from '@barocss/cad';
import {
  captureFeatureReferenceBinding,
  healFeatureTreeReferences,
  acceptSemanticHealItem,
} from '../src/engine/semanticTnpHeal';

const D = (features: unknown[]) => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features }) as any;
const makeBox = (id: string, w: number, d: number, h: number): Brep =>
  evaluateCadPart(
    D([
      { id: `${id}_sk`, kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
      { id, kind: 'extrude', sketch: `${id}_sk`, height: h },
    ]),
  ).outputs[0].brep;

function renameAll(brep: Brep, prefix: string): Brep {
  return {
    ...brep,
    faces: brep.faces.map((f, i) => ({ ...f, id: `${prefix}_f_${i}`, name: `${prefix}_face_${i}` })),
    loops: brep.loops.map(l => {
      const idx = brep.faces.findIndex(f => f.id === l.face);
      return { ...l, face: idx >= 0 ? `${prefix}_f_${idx}` : l.face };
    }),
    edges: brep.edges.map((e, i) => ({ ...e, id: `${prefix}_e_${i}`, name: `${prefix}_edge_${i}` })),
    coedges: brep.coedges.map(c => {
      const idx = brep.edges.findIndex(e => e.id === c.edge);
      return { ...c, edge: idx >= 0 ? `${prefix}_e_${idx}` : c.edge };
    }),
  };
}

test('#3462: @barocss/cad-model Semantic TNP feature-tree auto-heal + Studio 1-click accept', () => {
  const before = makeBox('base1', 20, 10, 6);
  const topFace = before.faces.find(f => {
    const a = analyticOfFace(f);
    return a?.kind === 'plane' && a.normal[2] > 0.99;
  });
  assert.ok(topFace, 'top face should exist');

  const binding = captureFeatureReferenceBinding(before, 'fillet_1', 'targetFaces[0]', 'face', topFace.id);
  assert.ok(binding, 'binding should be captured');

  // Upstream resize + complete ID/name scramble
  const after = renameAll(makeBox('base2', 22, 10, 6), 'v2');
  const report = healFeatureTreeReferences([binding], after);

  assert.equal(report.summary.total, 1);
  assert.equal(report.summary.autoHealed, 1);
  assert.equal(report.items[0].applied, true);
  assert.equal(report.items[0].requiresReview, false);
  assert.equal(report.diagnostics[0].diagnosticCode, 'TNP_REF_AUTO_HEALED');
  assert.equal(report.diagnostics[0].context?.featureId, 'fillet_1');
  assert.match(report.updatedBindings[0].entityRef, /^v2_face_/);

  // Also verify Studio 1-click review acceptance when confidence threshold forces review
  const strictReport = healFeatureTreeReferences([binding], after, { autoAcceptConfidence: 0.999 });
  assert.equal(strictReport.reviewQueue.length, 1);
  assert.equal(strictReport.items[0].requiresReview, true);

  const accepted = acceptSemanticHealItem([binding], strictReport.reviewQueue[0], after);
  assert.equal(accepted[0].entityRef, report.updatedBindings[0].entityRef);
});
