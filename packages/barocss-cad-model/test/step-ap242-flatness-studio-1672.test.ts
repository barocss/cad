import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBrep,
  exportStep,
  inspectStepFlatnessPmi,
  verifyAp242FlatnessPmi,
} from '@barocss/cad';
import { emptyDoc, rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, exportStudioStep } from '../src/engine/evaluate';

const STAMP = '2026-12-06T00:00:00';

function planarOpenSheetStep(): string {
  // Single open planar sheet (25 × 20 mm at X=50..75, Y=5..25, Z=6) exported as SHELL_BASED_SURFACE_MODEL.
  const pts: [number, number, number][] = [
    [50, 5, 6],
    [75, 5, 6],
    [75, 25, 6],
    [50, 25, 6],
  ];
  const line = (a: [number, number, number], b: [number, number, number]) => ({
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [a, b],
    weights: [1, 1],
  });
  const sheetBrep = buildBrep({
    source: { family: 'sheet-fixture', id: 'open-sheet' },
    vertices: pts.map((p, i) => ({ id: `v${i}`, point: p })),
    edges: [
      { id: 'e0', vertices: ['v0', 'v1'], curve: line(pts[0], pts[1]) },
      { id: 'e1', vertices: ['v1', 'v2'], curve: line(pts[1], pts[2]) },
      { id: 'e2', vertices: ['v2', 'v3'], curve: line(pts[2], pts[3]) },
      { id: 'e3', vertices: ['v3', 'v0'], curve: line(pts[3], pts[0]) },
    ],
    bodies: [{
      id: 'sheet_body',
      kind: 'sheet',
      shells: [{
        id: 'open_sh',
        closed: false,
        faces: [{
          id: 'sheet_face',
          name: 'sheet.top',
          sense: 'forward',
          surface: {
            kind: 'surface',
            degreeU: 1,
            degreeV: 1,
            knotsU: [0, 0, 1, 1],
            knotsV: [0, 0, 1, 1],
            controlPoints: [[pts[0], pts[3]], [pts[1], pts[2]]],
            weights: [[1, 1], [1, 1]],
          },
          loops: [{
            kind: 'outer',
            uses: [
              { edge: 'e0', sense: 'forward' },
              { edge: 'e1', sense: 'forward' },
              { edge: 'e2', sense: 'forward' },
              { edge: 'e3', sense: 'forward' },
            ],
          }],
        }],
      }],
    }],
  });
  return exportStep(sheetBrep, { name: 'OpenSheet', timestamp: STAMP });
}

test('#1672 Studio exportStudioStep exports AP242 flatness 0.10/0.30 mm with Panel Ω colours & open sheet and reopens cleanly', () => {
  // 40 × 30 × 12 mm Copper pad (#cc6633) with blue left datum face (#1267ab, 0.10 mm) & teal right face (#2d8a68, 0.30 mm)
  let doc: StudioDoc = rectanglePart(40, 30, 12);
  // Add an exact open surface sheet beside the solid to exercise mixed solid + open sheet AP242 round-trip (#806)
  doc = withNode(doc, { kind: 'import', name: 'OpenSheet', step: planarOpenSheetStep() });
  doc = {
    ...doc,
    bodies: {
      b1: {
        color: '#cc6633',
        faces: {
          'n1.side3': '#1267ab',
          'n1.side1': '#2d8a68',
        },
      },
    },
  };

  const exported = exportStudioStep(doc, {
    name: "O'Brien Panel Ω",
    timestamp: STAMP,
    flatnessPmi: [
      { id: 'SA-LEFT', name: "FCF-A O'Brien Ω", description: 'Left datum flatness', toleranceMM: 0.10, targetFaceId: 'n1.side3' },
      { id: 'SA-RIGHT', name: 'FCF-B Right Pad', description: 'Right face flatness', toleranceMM: 0.30, targetFaceId: 'n1.side1' },
    ],
  });

  // Verify mixed AP242 solid + open sheet + Part 21/EXPRESS flatness links independently
  assert.ok(exported.text.includes('MANIFOLD_SOLID_BREP('), 'expected solid body in AP242 STEP');
  assert.ok(exported.text.includes('SHELL_BASED_SURFACE_MODEL('), 'expected open sheet in AP242 STEP');
  const verified = verifyAp242FlatnessPmi(exported.text, [
    { targetFaceName: 'n1.side3', toleranceMM: 0.10, name: "FCF-A O'Brien Ω" },
    { targetFaceName: 'n1.side1', toleranceMM: 0.30, name: 'FCF-B Right Pad' },
  ]);
  assert.equal(verified.verified, true, verified.mismatches.join('\n'));
  assert.equal(exported.exportedFlatnessPmi?.length, 2);

  // Swapped face negative control fails
  const swapped = verifyAp242FlatnessPmi(exported.text, [
    { targetFaceName: 'n1.side3', toleranceMM: 0.30 },
    { targetFaceName: 'n1.side1', toleranceMM: 0.10 },
  ]);
  assert.equal(swapped.verified, false);

  // Fresh Studio Open of exported AP242 STEP restores 1 solid (14,400 mm³) + 1 open sheet + body/face colours + verified flatness PMI
  const reopenedDoc = withNode(emptyDoc(), { kind: 'import', name: "O'Brien Panel Ω", step: exported.text, solids: 2 });
  const reopened = evaluateDoc(reopenedDoc, 1);
  assert.ok(reopened.ok, reopened.ok ? '' : reopened.error.detail);
  assert.equal(reopened.bodies.length, 2);
  const solid = reopened.bodies.find(b => b.volume !== null && b.volume > 0);
  const sheet = reopened.bodies.find(b => b.volume === null);
  assert.ok(solid && sheet, 'expected 1 solid and 1 open surface sheet after fresh STEP reopen');
  assert.ok(Math.abs((solid.volume ?? 0) - 40 * 30 * 12) < 1e-4);
  assert.equal(solid.importedLook?.color, '#cc6633');
  const faceColors = Object.entries(solid.importedLook?.faces ?? {});
  assert.ok(faceColors.some(([k, v]) => k.endsWith('n1.side3') && v === '#1267ab'), JSON.stringify(faceColors));
  assert.ok(faceColors.some(([k, v]) => k.endsWith('n1.side1') && v === '#2d8a68'), JSON.stringify(faceColors));

  const pmi = inspectStepFlatnessPmi(exported.text);
  assert.equal(pmi.flatness.length, 2);
  assert.equal(pmi.unsupportedPmi.length, 0);
  assert.equal(pmi.invalidFlatness.length, 0);
});
