import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { evaluateCadPart, type Brep, type Curve, type Surface } from '@barocss/cad';
import { projectBreps, projectFourViews, projectGeometry, projectGeometryFourViews, renderSvg, renderPng, type ProjectionDocument, type ProjectionItem, type HiddenLineView } from '../src/index.js';

const blue = '#dbeafe', orange = '#fed7aa';
const top: HiddenLineView = { toward: [0, 0, 1], up: [0, 1, 0] };
const render = { width: 400, height: 300, padding: 20 };
function plate(min: [number, number] = [0, 0], max: [number, number] = [80, 50], height = 8, hole = true): Brep {
  return evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
    { id: 'outline', kind: 'sketch', profile: 'rectangle', min, max },
    { id: 'plate', kind: 'extrude', sketch: 'outline', height },
    ...(hole ? [{ id: 'bore', kind: 'hole' as const, target: 'plate', center: [40, 25] as [number, number], radius: 6 }] : []),
  ] }).outputs[0].brep;
}
function png(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), chunks: Uint8Array[] = [];
  for (let at = 8; at < bytes.length;) {
    const size = view.getUint32(at), name = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (name === 'IDAT') chunks.push(bytes.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  const width = view.getUint32(16), height = view.getUint32(20), rows = inflateSync(Buffer.concat(chunks));
  return { width, height, pixel(x: number, y: number) { const at = y * (width * 3 + 1) + 1 + 3 * x; return [...rows.subarray(at, at + 3)]; } };
}
async function sample(document: ProjectionDocument, points: readonly (readonly [number, number])[]) {
  const image = png(await renderPng(document, render)), p = document.views[0].projection;
  const dx = p.max[0] - p.min[0], dy = p.max[1] - p.min[1];
  const scale = Math.min((render.width - 2 * render.padding) / dx, (render.height - 2 * render.padding) / dy);
  const ox = (render.width - dx * scale) / 2 - p.min[0] * scale, oy = (render.height + dy * scale) / 2 + p.min[1] * scale;
  return points.map(([x, y]) => image.pixel(Math.floor(ox + x * scale), Math.floor(oy - y * scale)));
}

test('selected native part fill respects its real bore and unselected foreground geometry', async () => {
  const rear = plate(), foreground = plate([0, 0], [20, 50], 12, false);
  const document = projectBreps([rear, foreground], { view: top, fills: [{ bodyIndex: 0, color: blue }] });
  assert.deepEqual(await sample(document, [[30, 15], [10, 15], [40, 25]]), [[219, 234, 254], [255, 255, 255], [255, 255, 255]]);
  const svg = renderSvg(document);
  assert.match(svg, /fill="#dbeafe"/);
  assert.doesNotMatch(svg, /<image|data:image|stroke-dasharray/);
  assert.match(svg, / A 1 1 /, 'native circular outlines stay analytic');
  const plain = projectBreps([rear, foreground], { view: top });
  assert.deepEqual(document.views[0].projection, plain.views[0].projection, 'fills preserve complete line projection');
});

test('native face names and IDs select the same visible area without mutating input', async () => {
  const body = plate(), before = JSON.stringify(body);
  const face = body.faces.find(f => f.surface.kind === 'surface' && f.surface.controlPoints.flat().every(p => Math.abs(p[2] - 8) < 1e-8));
  assert.ok(face, 'fixture has an identifiable top face');
  const byId = projectBreps([body], { view: top, fills: [{ bodyIndex: 0, face: face.id, color: blue }] });
  assert.deepEqual(await sample(byId, [[20, 15], [40, 25]]), [[219, 234, 254], [255, 255, 255]]);
  if (face.name) {
    const byName = projectBreps([body], { view: top, fills: [{ bodyIndex: 0, face: face.name, color: blue }] });
    assert.equal(renderSvg(byId), renderSvg(byName));
    assert.deepEqual(await renderPng(byId, render), await renderPng(byName, render));
  }
  assert.equal(JSON.stringify(body), before);
});

test('mixed native, trimmed raw surface and mesh use one fill visibility computation', async () => {
  const sheet: Surface = { kind: 'surface', id: 'sheet', degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1], controlPoints: [[[0, 0, 12], [0, 50, 12]], [[80, 0, 12], [80, 50, 12]]], weights: [[1, 1], [1, 1]] };
  const items: ProjectionItem[] = [
    { id: 'rear', kind: 'brep', brep: plate([0, 0], [80, 50], 8, false) },
    { id: 'sheet', kind: 'surface', surface: sheet, trims: [{ keep: 'outside', uv: [[.3, .2], [.7, .2], [.7, .8], [.3, .8]] }] },
    { id: 'mesh', kind: 'mesh', positions: [50, 30, 14, 60, 30, 14, 60, 40, 14, 50, 40, 14], indices: [0, 1, 2, 0, 2, 3], open: true },
  ];
  const options = { view: top, fills: [{ item: 'rear', color: blue }, { item: 'mesh', color: orange }] };
  const document = projectGeometry(items, options);
  assert.equal(document.complete, true);
  assert.deepEqual(await sample(document, [[30, 15], [10, 15], [53, 34]]), [[219, 234, 254], [255, 255, 255], [254, 215, 170]]);
  const surfaceFill = projectGeometry(items, { view: top, fills: [{ item: 'sheet', color: orange }] });
  assert.deepEqual(await sample(surfaceFill, [[30, 15], [10, 15], [53, 34]]), [[255, 255, 255], [254, 215, 170], [255, 255, 255]]);
  assert.deepEqual(document.views[0].projection, projectGeometry(items, { view: top }).views[0].projection);
});

test('crossing sloped mesh fills change depth winner within the overlap', async () => {
  const items: ProjectionItem[] = [
    { id: 'rising', kind: 'mesh', positions: [0, 0, 0, 80, 0, 16, 80, 50, 16, 0, 50, 0], indices: [0, 1, 2, 0, 2, 3], open: true },
    { id: 'flat', kind: 'mesh', positions: [0, 0, 8, 80, 0, 8, 80, 50, 8, 0, 50, 8], indices: [0, 1, 2, 0, 2, 3], open: true },
  ];
  const fills = [{ item: 'rising', color: blue }, { item: 'flat', color: orange }];
  for (const order of [items, [...items].reverse()]) {
    const document = projectGeometry(order, { view: top, fills });
    assert.deepEqual(await sample(document, [[20, 15], [60, 15]]), [[254, 215, 170], [219, 234, 254]]);
  }
});

test('fills work in single/four views, while absent and empty selections keep exact defaults', async () => {
  const body = plate(), items: ProjectionItem[] = [{ id: 'body', kind: 'brep', brep: body }];
  for (const project of [projectBreps, projectFourViews]) {
    const plain = project([body]), empty = project([body], { fills: [] });
    assert.deepEqual(empty, plain);
    assert.equal(renderSvg(empty), renderSvg(plain));
    assert.deepEqual(await renderPng(empty), await renderPng(plain));
    const colored = project([body], { fills: [{ bodyIndex: 0, color: blue }] });
    assert.equal(colored.views.length, plain.views.length);
    assert.match(renderSvg(colored), /fill="#dbeafe"/);
    assert.notDeepEqual(await renderPng(colored), await renderPng(plain));
  }
  for (const project of [projectGeometry, projectGeometryFourViews]) {
    const plain = project(items), empty = project(items, { fills: [] });
    assert.deepEqual(empty, plain);
    assert.equal(renderSvg(empty), renderSvg(plain));
    assert.deepEqual(await renderPng(empty), await renderPng(plain));
    assert.match(renderSvg(project(items, { fills: [{ item: 'body', color: blue }] })), /fill="#dbeafe"/);
  }
});

test('invalid fill selectors and colors fail explicitly', () => {
  const body = plate();
  for (const selection of [
    { bodyIndex: -1, color: blue }, { bodyIndex: 1, color: blue }, { bodyIndex: .5, color: blue },
    { bodyIndex: 0, face: 'missing-face', color: blue }, { bodyIndex: 0, color: 'blue' },
    { bodyIndex: 0, color: '#fff' }, { bodyIndex: 0, color: '#ffffffff' }, { bodyIndex: 0, color: '#gg0000' },
  ]) assert.throws(() => projectBreps([body], { fills: [selection] }));
  const curve: Curve = { kind: 'curve', id: 'line', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [1, 0, 0]], weights: [1, 1] };
  const items: ProjectionItem[] = [{ id: 'body', kind: 'brep', brep: body }, { id: 'wire', kind: 'curve', curve }, { id: 'hidden', kind: 'hidden' }];
  for (const item of ['missing', 'wire', 'hidden']) assert.throws(() => projectGeometry(items, { fills: [{ item, color: blue }] }));
  assert.throws(() => projectGeometry(items, { fills: [{ item: 'body', face: 'missing-face', color: blue }] }));
});

test('last matching selector wins per face and receipts retain canonical effective colors', async () => {
  const body = plate();
  const face = body.faces.find(f => f.surface.kind === 'surface' && f.surface.controlPoints.flat().every(p => Math.abs(p[2] - 8) < 1e-8));
  assert.ok(face);
  const document = projectBreps([body], { view: top, fills: [{bodyIndex:0,color:orange},{bodyIndex:0,face:face.id,color:'#DBEAFE'}] });
  assert.deepEqual(await sample(document, [[20,15]]), [[219,234,254]]);
  assert.deepEqual(document.fillSelections?.find(receipt => receipt.color === blue), {bodyIndex:0,faces:[face.id],color:blue});
  const others=document.fillSelections?.find(receipt => receipt.color === orange);
  assert.ok(others);assert.equal(others.faces.length,body.faces.length-1);assert.ok(!others.faces.includes(face.id));
});

test('fully occluded valid fill selection keeps its receipt and produces no colored polygons', async () => {
  const rear=plate([0,0],[80,50],8,false),front=plate([0,0],[80,50],12,false);
  const document=projectBreps([rear,front],{view:top,fills:[{bodyIndex:0,color:blue}]});
  assert.deepEqual(document.views[0].fills,[]);
  assert.deepEqual(document.fillSelections,[{bodyIndex:0,faces:rear.faces.map(face=>face.id),color:blue}]);
  const plain=projectBreps([rear,front],{view:top});
  assert.deepEqual(await renderPng(document,render),await renderPng(plain,render));
});

test('fillSegmentsPerQuarter aligns curved-boundary fills tightly with analytic circular outlines (#870)', async () => {
  const ring = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 's1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 40 },
      { id: 'boss', kind: 'extrude', sketch: 's1', height: 20 },
      { id: 's2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 22 },
      { id: 'hole', kind: 'extrude', sketch: 's2', height: 20 },
      { id: 'ring', kind: 'difference', target: 'boss', tool: 'hole' },
    ],
  }).outputs[0].brep;
  const coarse = projectBreps([ring], { view: top, segmentsPerQuarter: 6, fills: [{ bodyIndex: 0, color: blue }] });
  const aligned = projectBreps([ring], { view: top, segmentsPerQuarter: 6, fillSegmentsPerQuarter: 32, fills: [{ bodyIndex: 0, color: blue }] });
  assert.deepEqual(aligned.views[0].projection, coarse.views[0].projection, 'HLR analytic outlines remain unchanged');
  const inside = (polys: readonly (readonly (readonly [number, number])[])[], x: number, y: number) => polys.some(poly => {
    let w = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const cr = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
      if (a[1] <= y && b[1] > y && cr > 0) w++;
      if (a[1] > y && b[1] <= y && cr < 0) w--;
    }
    return w !== 0;
  });
  const coarsePolys = coarse.views[0].fills![0].polygons, alignedPolys = aligned.views[0].fills![0].polygons;
  let coarseUnderfill = 0, alignedUnderfill = 0, coarseBleed = 0, alignedBleed = 0;
  for (let i = 0; i < 360; i++) {
    const angle = (i + 0.5) * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
    if (!inside(coarsePolys, 39.85 * cos, 39.85 * sin)) coarseUnderfill++;
    if (!inside(alignedPolys, 39.85 * cos, 39.85 * sin)) alignedUnderfill++;
    if (inside(coarsePolys, 21.92 * cos, 21.92 * sin)) coarseBleed++;
    if (inside(alignedPolys, 21.92 * cos, 21.92 * sin)) alignedBleed++;
  }
  assert.ok(coarseUnderfill > 100 && coarseBleed > 100, 'coarse circular fill exhibits expected chord gap and hole bleed');
  assert.equal(alignedUnderfill, 0, 'aligned circular fill eliminates outer crescent gap');
  assert.equal(alignedBleed, 0, 'aligned circular fill eliminates inner circular hole bleed');
  assert.doesNotThrow(() => renderSvg(aligned, render));
  assert.ok((await renderPng(aligned, render)).length > 500);
  for (const invalid of [0, -1, 1.5, 129, Number.NaN]) {
    assert.throws(() => projectBreps([ring], { view: top, fillSegmentsPerQuarter: invalid, fills: [{ bodyIndex: 0, color: blue }] }), /fillSegmentsPerQuarter/);
  }
});

test('high-precision curved fills handle multi-color crossing cylinders without sliver errors (#870)', async () => {
  const vertical = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 },
      { id: 'c', kind: 'extrude', sketch: 's', from: -20, height: 40 },
    ],
  }).outputs[0].brep;
  const horizontal = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'circle', plane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] }, center: [0, 0], radius: 12 },
      { id: 'c', kind: 'extrude', sketch: 's', from: -20, height: 40 },
    ],
  }).outputs[0].brep;
  const document = projectBreps([vertical, horizontal], {
    camera: { position: [80, -100, 60], target: [0, 0, 0], up: [0, 0, 1] },
    segmentsPerQuarter: 12,
    fillSegmentsPerQuarter: 32,
    fills: [{ bodyIndex: 0, color: blue }, { bodyIndex: 1, color: orange }],
  });
  const svg = renderSvg(document, render);
  assert.ok(svg.includes(`fill="${blue}"`) && svg.includes(`fill="${orange}"`));
  assert.ok((await renderPng(document, render)).length > 500);
});
