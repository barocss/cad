import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateCadPart, type Brep, type CadPartDocument } from '@barocss/cad';
import {
  EXTENDED_VIEW_IDS,
  ORIENTATIONS,
  PRINCIPAL_VIEW_IDS,
  VIEW_IDS,
  allViewsFor,
  isExtendedViewId,
  principalViewsFor,
  projectBreps,
  projectFourViews,
  projectGeometry,
  projectGeometrySixViews,
  projectSixViews,
  renderPng,
  renderSvg,
  viewProjectionMatrix,
  viewsFor,
} from '../src/index.js';

const OPPOSITE_PAIRS: readonly (readonly [
  (typeof PRINCIPAL_VIEW_IDS)[number],
  (typeof PRINCIPAL_VIEW_IDS)[number],
])[] = [
  ['front', 'back'],
  ['top', 'bottom'],
  ['right', 'left'],
];

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

const dot = (a: readonly [number, number, number], b: readonly [number, number, number]) =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: readonly [number, number, number], b: readonly [number, number, number]): [number, number, number] => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm = (a: readonly [number, number, number]) => Math.hypot(a[0], a[1], a[2]);
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

/** Asymmetric stepped block with an off-center raised boss and corner pocket. */
function makeAsymmetricPart(): Brep {
  const doc: CadPartDocument = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'base-sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
      { id: 'base', kind: 'extrude', sketch: 'base-sk', height: 24 },
      { id: 'boss-sk', kind: 'sketch', plane: { origin: [0, 0, 24], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'circle', center: [20, 14], radius: 10 },
      { id: 'boss-raw', kind: 'extrude', sketch: 'boss-sk', height: 14 },
      { id: 'with-boss', kind: 'union', target: 'base', tool: 'boss-raw' },
      { id: 'step-sk', kind: 'sketch', plane: { origin: [0, 0, 12], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [46, 22], max: [82, 52] },
      { id: 'step-tool', kind: 'extrude', sketch: 'step-sk', height: 16 },
      { id: 'part', kind: 'difference', target: 'with-boss', tool: 'step-tool' },
    ],
  };
  const evaluated = evaluateCadPart(doc);
  assert.ok(evaluated.outputs[0]?.brep, 'asymmetric part should evaluate to a valid B-rep');
  return evaluated.outputs[0].brep;
}

function pngDimensions(bytes: Uint8Array): { width: number; height: number } {
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    assert.equal(bytes[i], PNG_SIGNATURE[i], `PNG signature byte ${i}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    width: view.getUint32(16, false),
    height: view.getUint32(20, false),
  };
}

test('principalViewsFor defines six orthonormal third-angle orthographic frames for every orientation', () => {
  assert.deepEqual(PRINCIPAL_VIEW_IDS, ['front', 'back', 'top', 'bottom', 'right', 'left']);
  assert.deepEqual(VIEW_IDS, ['front', 'top', 'right', 'iso']);
  assert.equal(EXTENDED_VIEW_IDS.length, 9);

  for (const id of PRINCIPAL_VIEW_IDS) {
    assert.equal(isExtendedViewId(id), true, `isExtendedViewId(${id})`);
  }

  for (const o of ORIENTATIONS) {
    const p = principalViewsFor(o);
    const v = viewsFor(o);
    const all = allViewsFor(o);
    assert.deepEqual(Object.keys(p), [...PRINCIPAL_VIEW_IDS]);
    assert.equal(Object.keys(v).length, 4);
    assert.equal(Object.keys(all).length, 9);

    const bases = Object.fromEntries(
      PRINCIPAL_VIEW_IDS.map(id => [id, viewProjectionMatrix(p[id])]),
    ) as Record<(typeof PRINCIPAL_VIEW_IDS)[number], ReturnType<typeof viewProjectionMatrix>>;

    for (const id of PRINCIPAL_VIEW_IDS) {
      const m = bases[id];
      assert.ok(near(norm(m.right), 1), `${o}/${id} right unit`);
      assert.ok(near(norm(m.up), 1), `${o}/${id} up unit`);
      assert.ok(near(norm(m.toward), 1), `${o}/${id} toward unit`);
      assert.ok(near(dot(m.right, m.up), 0), `${o}/${id} right ⟂ up`);
      assert.ok(near(dot(m.right, m.toward), 0), `${o}/${id} right ⟂ toward`);
      assert.ok(near(dot(m.up, m.toward), 0), `${o}/${id} up ⟂ toward`);
      const rxu = cross(m.right, m.up);
      assert.ok(near(dot(rxu, m.toward), 1), `${o}/${id} right-handed basis`);
    }

    // Opposite principal views look along antiparallel directions.
    for (const [a, b] of OPPOSITE_PAIRS) {
      assert.ok(near(dot(bases[a].toward, bases[b].toward), -1), `${o}: ${a} opposite ${b}`);
    }

    // Third-angle alignment: front, top, bottom share horizontal +right; front, back, right, left share +Z up.
    assert.ok(near(dot(bases.front.right, bases.top.right), 1), `${o}: front/top horizontal alignment`);
    assert.ok(near(dot(bases.front.right, bases.bottom.right), 1), `${o}: front/bottom horizontal alignment`);
    for (const side of ['front', 'back', 'right', 'left'] as const) {
      assert.ok(near(dot(bases[side].up, [0, 0, 1]), 1), `${o}/${side}: +Z up`);
    }
  }
});

test('single-view back, bottom, and left projections reflect distinct visibility on an asymmetric part', () => {
  const brep = makeAsymmetricPart();
  const topDoc = projectBreps([brep], { view: 'top' });
  const bottomDoc = projectBreps([brep], { view: 'bottom' });
  const frontDoc = projectBreps([brep], { view: 'front' });
  const backDoc = projectBreps([brep], { view: 'back' });
  const rightDoc = projectBreps([brep], { view: 'right' });
  const leftDoc = projectBreps([brep], { view: 'left' });

  for (const [id, doc] of [
    ['top', topDoc],
    ['bottom', bottomDoc],
    ['front', frontDoc],
    ['back', backDoc],
    ['right', rightDoc],
    ['left', leftDoc],
  ] as const) {
    assert.equal(doc.views.length, 1);
    assert.equal(doc.views[0].id, id);
    assert.ok(doc.views[0].projection.edges.length > 0, `${id} should emit edges`);
  }

  // From the bottom (flat XY base), the top boss & upper step cutout are hidden, so visible ink count differs from top.
  const visiblePieces = (doc: ReturnType<typeof projectBreps>) =>
    doc.views[0].projection.edges.flatMap(e => e.pieces).filter(p => p.visible && p.ink !== false).length;
  assert.ok(
    visiblePieces(topDoc) > visiblePieces(bottomDoc),
    `top visible pieces (${visiblePieces(topDoc)}) should exceed flat bottom (${visiblePieces(bottomDoc)})`,
  );

  // Scene entry point also accepts back/bottom/left directly.
  const geomBottom = projectGeometry([{ id: 'part', kind: 'brep', brep }], { view: 'bottom' });
  assert.equal(geomBottom.views[0].id, 'bottom');
  assert.equal(geomBottom.complete, true);
});

test('projectSixViews and projectGeometrySixViews render a 3x2 SVG/PNG sheet and validate limits', async () => {
  const brep = makeAsymmetricPart();

  const brepDoc = projectSixViews([brep], {
    fills: [{ bodyIndex: 0, color: '#dbeafe' }],
  });
  assert.deepEqual(brepDoc.views.map(v => v.id), [...PRINCIPAL_VIEW_IDS]);

  const svg = renderSvg(brepDoc, { hiddenLines: true, compactFills: true });
  assert.ok(svg.includes('width="1500" height="1000"'), '6-view default SVG should be 1500x1000 (3x2)');
  for (const id of PRINCIPAL_VIEW_IDS) {
    assert.ok(svg.includes(`data-view="${id}"`), `SVG should contain data-view="${id}"`);
  }

  const png = await renderPng(brepDoc, { hiddenLines: true });
  assert.deepEqual(pngDimensions(png), { width: 1500, height: 1000 });

  // Four-view default remains 1000x1000 (2x2) for backward compatibility.
  const fourSvg = renderSvg(projectFourViews([brep]));
  assert.ok(fourSvg.includes('width="1000" height="1000"'));

  // Mixed-scene six-view projection preserves item coverage across all 6 views.
  const sceneDoc = projectGeometrySixViews(
    [{ id: 'bracket', kind: 'brep', brep }],
    { fills: [{ item: 'bracket', color: '#e2e8f0' }] },
  );
  assert.equal(sceneDoc.complete, true);
  assert.deepEqual(sceneDoc.views.map(v => v.id), [...PRINCIPAL_VIEW_IDS]);
  assert.equal(sceneDoc.coverage[0].views.length, 6);

  // Detail callouts attach cleanly onto a 6-view sheet.
  const detailSvg = renderSvg(brepDoc, {
    details: [{ id: 'A', parentId: 'top', region: { shape: 'circle', center: [20, 14], radius: 14 }, scale: 2 }],
  });
  assert.ok(detailSvg.includes('data-detail="A"'));
  assert.ok(detailSvg.includes('data-parent-view="top"'));

  // Validation guards: reject >6 views, 0 views, and view/camera overrides on projectSixViews.
  assert.throws(
    () => renderSvg({ ...brepDoc, views: [...brepDoc.views, brepDoc.views[0]] }),
    /one to six/i,
  );
  assert.throws(
    () => renderSvg({ ...brepDoc, views: [] }),
    /one to six/i,
  );
  assert.throws(
    () => projectSixViews([brep], { view: 'front' } as unknown as Parameters<typeof projectSixViews>[1]),
    /Six-view projection does not accept/i,
  );
});
