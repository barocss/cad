import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep } from '@barocss/cad';
import { emptyDoc } from '../src/doc';
import { partSnapshot } from '../src/engine';
import { importSvgToDoc, importSvgToSketchNode } from '../src/sketch';

test('importSvgToDoc inserts a native editable SketchNode (not underlay) that extrudes directly to a strict watertight B-Rep', () => {
  const plateSvg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="80mm" height="40mm" viewBox="0 0 80 40">
      <rect id="frame" x="0" y="0" width="80" height="40" rx="4" ry="4" />
      <circle id="hole_l" cx="15" cy="20" r="4" />
      <circle id="hole_r" cx="65" cy="20" r="4" />
      <line id="ref_axis" x1="0" y1="20" x2="80" y2="20" />
      <text id="part_no" x="30" y="22">REV-A</text>
    </svg>`;

  const baseDoc = emptyDoc();
  const imported = importSvgToDoc(baseDoc, plateSvg);
  assert.ok(imported.node, 'native SketchNode created');
  assert.equal(imported.node.kind, 'sketch');
  assert.equal(imported.node.profile, 'loop');
  assert.deepEqual(imported.nodeIndices, [0]);
  assert.equal(imported.node.holes?.length, 2, 'both circular holes preserved as native loop holes');
  assert.equal(imported.node.construction?.length, 1, 'open reference line preserved as editable construction shape');
  assert.equal(imported.report.unsupportedElements.length, 1);
  assert.equal(imported.report.unsupportedElements[0].tagName, 'text');

  // Append a native Extrude feature directly referencing the imported SketchNode
  const height = 5;
  const extrudedDoc = {
    ...imported.doc,
    nodes: [
      ...imported.doc.nodes,
      { kind: 'extrude' as const, sketch: imported.nodeIndices[0], height },
    ],
  };
  const snap = partSnapshot(extrudedDoc);
  assert.equal(snap.outputs.length, 1);
  const brep = snap.outputs[0].brep;
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, `strict B-Rep failed: ${check.issues.join(', ')}`);
  const vol = brepMassProperties(brep, 1).volume;
  const expectedArea = (80 * 40 - 4 * (4 * 4 - 0.25 * Math.PI * 16)) - 2 * (Math.PI * 16);
  assert.ok(
    Math.abs(vol - expectedArea * height) < 0.25,
    `expected volume ~${expectedArea * height}, got ${vol}`,
  );
});

test('importSvgToSketchNode populates editable outline (points, bulges, beziers) for single-loop sketches and handles open-only SVGs', () => {
  // Single closed rounded path with cubic Bézier + circular arc -> editable outline populated!
  const singleLoopSvg = `<svg width="60mm" height="40mm" viewBox="0 0 60 40">
    <path d="M 10,10 H 40 A 10,10 0 0150,20 C 50,30 35,35 25,35 L 10,30 Z" />
  </svg>`;
  const singleRes = importSvgToSketchNode(singleLoopSvg);
  assert.ok(singleRes.node && singleRes.node.profile === 'loop');
  assert.ok(singleRes.node.outline, 'single closed loop populates editable SketchOutline');
  assert.ok(singleRes.node.outline.points.length >= 4);
  assert.ok(singleRes.node.outline.bulges?.some(b => Math.abs(b) > 0), 'analytic arc bulge preserved on outline');
  assert.ok(singleRes.node.outline.beziers?.some(b => b !== null), 'exact cubic Bézier handle preserved on outline');

  // Open-only SVG -> editable open loop SketchNode (closed: false)
  const openOnlySvg = `<svg width="50mm" height="20mm" viewBox="0 0 50 20">
    <path d="M 0,10 C 15,0 35,20 50,10" />
  </svg>`;
  const openRes = importSvgToSketchNode(openOnlySvg);
  assert.ok(openRes.node && openRes.node.profile === 'loop');
  assert.equal(openRes.node.closed, false);
  assert.ok(openRes.node.end);
  assert.equal(openRes.node.segments.length, 1);
  assert.equal(openRes.node.segments[0].kind, 'nurbs');
});
