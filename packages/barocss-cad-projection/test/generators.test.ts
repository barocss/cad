import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { projectBreps, projectFourViews, renderSvg, renderPng, type ProjectionDocument } from '../src/index.js';
import { generatorCaseIds, generatorInput, generatorSources } from '../examples/generator-inputs.js';
import { buildGeneratorCase } from '../examples/generator-fixtures.js';
function image(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), chunks: Uint8Array[] = [];
  for (let at = 8; at < bytes.length;) { const length = view.getUint32(at); if (String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === 'IDAT') chunks.push(bytes.subarray(at + 8, at + 8 + length)); at += length + 12; }
  const width = view.getUint32(16), height = view.getUint32(20), rows = inflateSync(Buffer.concat(chunks));
  assert.equal(view.getUint8(24), 8, 'the CPU writer uses 8-bit channels');
  assert.equal(view.getUint8(25), 2, 'the CPU writer uses RGB');
  const stride = width * 3 + 1; assert.equal(rows.length, stride * height);
  for (let y = 0; y < height; y++) assert.equal(rows[y * stride], 0, 'the CPU writer uses unfiltered scanlines');
  let darkPixels = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const at = y * (width * 3 + 1) + 1 + 3 * x; if (rows[at] < 80 && rows[at + 1] < 80 && rows[at + 2] < 80) darkPixels++; }
  return { width, height, darkPixels, pixel(x: number, y: number) {
    if (x < 0 || y < 0 || x >= width || y >= height) return undefined;
    const at = y * stride + 1 + 3 * x; return [rows[at], rows[at + 1], rows[at + 2]];
  } };
}
const camRegressionRender = { width: 900, height: 700, padding: 40, hiddenLines: false } as const;
function projectedPixel(document: ProjectionDocument, point: readonly [number, number, number]) {
  const p = document.views[0].projection, render = camRegressionRender;
  const x = point.reduce((sum, value, k) => sum + value * p.right[k], 0), y = point.reduce((sum, value, k) => sum + value * p.up[k], 0);
  const dx = p.max[0] - p.min[0], dy = p.max[1] - p.min[1], scale = Math.min((render.width - 2 * render.padding) / dx, (render.height - 2 * render.padding) / dy);
  return [(render.width - dx * scale) / 2 - p.min[0] * scale + x * scale, (render.height + dy * scale) / 2 + p.min[1] * scale - y * scale] as const;
}
for (const id of generatorCaseIds) test(`${id}: qualified actual native outputs produce one/four/small CPU images`, async () => {
  const fixture = buildGeneratorCase(id), before = JSON.stringify(fixture.breps), inputBefore = JSON.stringify(fixture.input);
  assert.equal(fixture.metadata.evaluationApi, 'evaluateCadPart'); assert.equal(fixture.metadata.inputUnchanged, true);
  assert.equal(fixture.input.features[0].kind, fixture.metadata.qualifiedKind); assert.equal(fixture.input.features[0].id, fixture.metadata.qualifiedFeatureId);
  assert.equal(fixture.breps.length, fixture.final.outputs.length); assert.ok(fixture.breps.length > 0);
  fixture.breps.forEach((brep, i) => assert.equal(brep, fixture.final.outputs[i].brep, 'retain every actual native output'));
  assert.deepEqual(fixture.camera, { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] });
  const single = projectBreps(fixture.breps, { camera: fixture.camera, fills: fixture.fillSelections }), four = projectFourViews(fixture.breps, { fills: fixture.fillSelections });
  assert.deepEqual(four.views.map(view => view.id), ['front', 'top', 'right', 'iso']);
  for (const [document, width, height, padding] of [[single, 900, 700, 40], [four, 1000, 1000, 40], [single, 320, 240, 16]] as const) {
    const options = { width, height, padding, hiddenLines: false }, svg = renderSvg(document, options), png = image(await renderPng(document, options));
    assert.deepEqual([png.width, png.height], [width, height]); assert.ok(png.darkPixels > 0, 'the actual output has nonblank line ink');
    assert.doesNotMatch(svg, /stroke-dasharray|<text|<image|data:image/);
    assert.ok(document.views.every(view => view.projection.edges.some(edge => edge.pieces.some(piece => piece.visible && piece.ink !== false))));
    assert.ok(document.views.some(view => view.fills?.some(fill => fill.polygons.length > 0)));
  }
  if (id.includes('cam-') || id.includes('spring-') || id.includes('bevel-')) assert.ok(single.diagnostics.some(diagnostic => diagnostic.code === 'POLYLINE_APPROXIMATION'), 'fitted native boundaries retain approximation diagnostics');
  const face = fixture.breps[0].faces.find(face => face.name); assert.ok(face?.name);
  const byId = projectBreps(fixture.breps, { camera: fixture.camera, fills: [{ bodyIndex: 0, face: face.id, color: '#dcfce7' }] });
  const byName = projectBreps(fixture.breps, { camera: fixture.camera, fills: [{ bodyIndex: 0, face: face.name, color: '#dcfce7' }] });
  assert.equal(renderSvg(byId), renderSvg(byName)); assert.deepEqual(byId.fillSelections, byName.fillSelections);
  assert.throws(() => projectBreps(fixture.breps, { fills: [{ bodyIndex: 0, face: 'missing-native-face', color: '#dcfce7' }] }), /does not exist/);
  assert.equal(JSON.stringify(fixture.breps), before); assert.equal(JSON.stringify(fixture.input), inputBefore);
});
test('the eight portable literal documents match their pinned source protocol and SHA', () => {
  assert.equal(generatorCaseIds.length, 8);
  for (const id of generatorCaseIds) {
    const provenance = generatorSources[id], bytes = readFileSync(resolve('../..', provenance.source)), source = JSON.parse(bytes.toString('utf8'));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), provenance.sha256);
    const input = generatorInput(id); assert.deepEqual(input, source.input.partDocument); assert.deepEqual(JSON.parse(JSON.stringify(input)), input);
    const independent = generatorInput(id); assert.notEqual(input, independent); assert.notEqual(input.features, independent.features);
    assert.notEqual(input.features[0], independent.features[0]);
  }
});

test('cam RIGHT keeps both complete exterior contours with and without fills', async () => {
  const fixture = buildGeneratorCase('r12c-cam-flat-345');
  for (const id of ['f_o0ev', 'f_o28ev']) assert.ok(fixture.breps[0].edges.some(edge => edge.id === id), 'supplementary actual native boundary identity');
  for (const fills of [undefined, fixture.fillSelections]) {
    const document = projectBreps(fixture.breps, { view: 'right', ...(fills ? { fills } : {}) }), projection = document.views[0].projection;
    for (const [actual, expected] of [[projection.right, [0, 1, 0]], [projection.up, [0, 0, 1]], [projection.toward, [1, 0, 0]]] as const) assert.ok(actual.every((value, k) => value === expected[k]));
    const svg = renderSvg(document, camRegressionRender), png = image(await renderPng(document, camRegressionRender));
    assert.match(svg, /<g fill="none" stroke="#1e2026" stroke-width="1.6">/); assert.doesNotMatch(svg, /stroke-dasharray/);
    for (const [x, expectedEdgeName] of [[20, 'f.dwell2#6|f.rise1#1~sil'], [-28, 'f.dwell1#6|f.return1#1~sil']] as const) {
      const pieces = projection.edges.flatMap(edge => edge.pieces).filter(piece => piece.visible && piece.ink !== false).flatMap(piece => piece.curve.kind === 'line' && Math.abs(piece.curve.a[0] - x) <= 1e-8 && Math.abs(piece.curve.b[0] - x) <= 1e-8 ? [{ lo: Math.min(piece.curve.a[1], piece.curve.b[1]), hi: Math.max(piece.curve.a[1], piece.curve.b[1]) }] : []).sort((a, b) => a.lo - b.lo);
      let end = 0;
      assert.ok(pieces.length > 0, `the complete exterior at projected x=${x} must have visible exact-line pieces`);
      for (const piece of pieces) { assert.ok(piece.lo <= end + 1e-8, 'the 8 mm exterior has no missing interval'); end = Math.max(end, piece.hi); }
      assert.ok(end >= 8 - 1e-8, 'the visible exterior reaches the upper cap');
      const escaped = expectedEdgeName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const edgeGroups = [...svg.matchAll(new RegExp(`<g data-edge="${escaped}">([\\s\\S]*?)</g>`, 'g'))];
      const segments = edgeGroups.flatMap(group => [...group[1].matchAll(/d="M ([^"]+)"/g)].map(match => match[1].split(/[\sML]+/).filter(Boolean).map(Number)));
      for (let i = 1; i <= 15; i++) {
        const z = i / 2;
        assert.ok(segments.some(segment => segment.length === 4 && Math.abs(segment[0] - x) <= 1e-8 && Math.abs(segment[2] - x) <= 1e-8 && z >= Math.min(segment[1], segment[3]) - 1e-8 && z <= Math.max(segment[1], segment[3]) + 1e-8), 'the black SVG stroke contains the independent world probe');
        const [px, py] = projectedPixel(document, [0, x, z]);
        // Half the 1.6 px line width plus nearest-pixel diagonal error is
        // 0.8 + sqrt(0.5) < 2 px. This fixed budget is independent of model fit.
        // The asserted default stroke is [30,32,38], width 1.6 px. The
        // antialiaser gives coverage >=0.8 at the nearest vertical pixel
        // column: ceil(255-(255-38)*0.8)=82 bounds all channels over white.
        let ink = false;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
          const ix = Math.floor(px) + dx, iy = Math.floor(py) + dy;
          if (Math.hypot(ix + .5 - px, iy + .5 - py) > 2) continue;
          const pixel = png.pixel(ix, iy);
          if (pixel && pixel.every(value => value <= 82)) ink = true;
        }
        assert.equal(ink, true, `the CPU image retains exterior ink at world Y=${x}, Z=${z}`);
      }
    }
  }
});

test('bevel TOP retains all twenty native tip arcs in SVG and main/small CPU images', async () => {
  const fixture = buildGeneratorCase('r12b-bevel-m2-z20-z40');
  const witnesses = fixture.metadata.proof.projectionWitnesses.find(row => row.view === 'top' && row.kind === 'twenty-real-tip-arcs');
  assert.ok(witnesses); assert.equal(witnesses.points.length, 20);
  type Arc = Extract<ProjectionDocument['views'][number]['projection']['edges'][number]['pieces'][number]['curve'], { kind: 'arc' }>;
  // The native rational-circle oracle checks carriers at 1e-8 mm. This is
  // separate from the bevel flank fit, visibility sampling and raster error.
  const carrierTolerance = 1e-8;
  const angleInSpan = (angle: number, start: number, end: number, tolerance: number) => {
    const turn = Math.round(((start + end) / 2 - angle) / (2 * Math.PI));
    return [turn - 1, turn, turn + 1].some(k => angle + k * 2 * Math.PI >= Math.min(start, end) - tolerance && angle + k * 2 * Math.PI <= Math.max(start, end) + tolerance);
  };
  const arcContains = (arc: Arc, point: readonly number[]) => {
    const dx = point[0] - arc.center[0], dy = point[1] - arc.center[1], determinant = arc.u[0] * arc.v[1] - arc.u[1] * arc.v[0];
    assert.notEqual(determinant, 0, 'the axial tip circle must project to a rank-two arc');
    const cosine = (dx * arc.v[1] - dy * arc.v[0]) / determinant, sine = (arc.u[0] * dy - arc.u[1] * dx) / determinant;
    const radius = Math.hypot(...arc.u);
    return Math.abs(Math.hypot(cosine, sine) - 1) * radius <= carrierTolerance && angleInSpan(Math.atan2(sine, cosine), arc.t0, arc.t1, carrierTolerance / radius);
  };
  const xml = (text: string) => text.replace(/[&<>"']/g, value => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[value]!);
  const regex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Inspect the actual SVG matrix and unit-circle A commands. Do not call
  // the production curveSvg serializer to manufacture the expected path.
  function svgArcContains(svg: string, edgeName: string, point: readonly number[]): boolean {
    const groups = [...svg.matchAll(new RegExp(`<g data-edge="${regex(xml(edgeName))}">([\\s\\S]*?)</g>`, 'g'))];
    return groups.some(group => [...group[1].matchAll(/<path transform="matrix\(([^"]+)\)" d="([^"]+)"\/>/g)].some(path => {
      const matrix = path[1].split(/\s+/).map(Number), tokens = path[2].split(/\s+/), [a, b, c, d, ox, oy] = matrix;
      assert.equal(matrix.length, 6); assert.ok(matrix.every(Number.isFinite)); assert.equal(tokens.shift(), 'M');
      let x = Number(tokens.shift()), y = Number(tokens.shift());
      const determinant = a * d - b * c, px = point[0] - ox, py = point[1] - oy;
      assert.notEqual(determinant, 0);
      const u = (px * d - py * c) / determinant, v = (a * py - b * px) / determinant, radius = Math.hypot(a, b);
      if (Math.abs(Math.hypot(u, v) - 1) * radius > carrierTolerance) return false;
      while (tokens.length) {
        assert.equal(tokens.shift(), 'A'); assert.equal(Number(tokens.shift()), 1); assert.equal(Number(tokens.shift()), 1); assert.equal(Number(tokens.shift()), 0);
        const large = Number(tokens.shift()), positive = Number(tokens.shift()), nx = Number(tokens.shift()), ny = Number(tokens.shift());
        assert.ok((large === 0 || large === 1) && (positive === 0 || positive === 1));
        const start = Math.atan2(y, x), finish = Math.atan2(ny, nx);
        let sweep = ((finish - start) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
        if (!positive) sweep -= 2 * Math.PI;
        assert.equal(Math.abs(sweep) > Math.PI + 1e-12, large === 1);
        if (angleInSpan(Math.atan2(v, u), start, start + sweep, carrierTolerance / radius)) return true;
        x = nx; y = ny;
      }
      return false;
    }));
  }
  for (const fills of [undefined, fixture.fillSelections]) {
    const document = projectBreps(fixture.breps, { view: 'top', ...(fills ? { fills } : {}) }), projection = document.views[0].projection;
    for (const [actual, expected] of [[projection.right, [1, 0, 0]], [projection.up, [0, 1, 0]], [projection.toward, [0, 0, 1]]] as const) assert.ok(actual.every((value, k) => value === expected[k]), 'TOP must use the declared native XYZ basis');
    type TipMatch = { edge: typeof projection.edges[number]; arc: Arc; point: number[] };
    const candidateFor = (world: readonly number[], omitted?: string): TipMatch | undefined => {
      const point = [world.reduce((sum, value, k) => sum + value * projection.right[k], 0), world.reduce((sum, value, k) => sum + value * projection.up[k], 0)];
      for (const edge of projection.edges) {
        if (edge.name === omitted || edge.faceGuide || !edge.circle) continue;
        if (Math.hypot(edge.circle.center[0], edge.circle.center[1], edge.circle.center[2] - world[2]) > carrierTolerance || Math.abs(edge.circle.radius - Math.hypot(world[0], world[1])) > carrierTolerance) continue;
        for (const piece of edge.pieces) if (piece.visible && piece.ink !== false && piece.curve.kind === 'arc' && arcContains(piece.curve, point)) return { edge, arc: piece.curve, point };
      }
    };
    const matches: TipMatch[] = witnesses.points.map((world, i) => {
      const match = candidateFor(world); assert.ok(match, `tooth ${i + 1} needs its actual visible circular tip span`);
      assert.equal(candidateFor(world, match.edge.name), undefined, 'removing this tip span must fail the same fixed witness, not fall back to a nearby tooth');
      return match;
    });
    assert.equal(new Set(matches.map(match => match.edge.name)).size, 20, 'twenty distinct actual tooth-tip edges must cover the fixed twenty witnesses');
    for (const render of [{ width: 900, height: 700, padding: 40, hiddenLines: false }, { width: 320, height: 240, padding: 16, hiddenLines: false }]) {
      const svg = renderSvg(document, render), png = image(await renderPng(document, render));
      assert.deepEqual([png.width, png.height], [render.width, render.height]);
      assert.match(svg, /<g fill="none" stroke="#1e2026" stroke-width="1.6">/); assert.doesNotMatch(svg, /stroke-dasharray|<image|data:image/);
      const dx = projection.max[0] - projection.min[0], dy = projection.max[1] - projection.min[1];
      const scale = Math.min((render.width - 2 * render.padding) / dx, (render.height - 2 * render.padding) / dy);
      const ox = (render.width - dx * scale) / 2 - projection.min[0] * scale, oy = (render.height + dy * scale) / 2 + projection.min[1] * scale;
      for (const [i, { edge, arc, point }] of matches.entries()) {
        assert.equal(svgArcContains(svg, edge.name, point), true, `the real black SVG path must contain tooth ${i + 1}`);
        // curves.ts uses max(4,ceil(sweep/(pi/32))) uniform arc chords.
        // Their circle sagitta bounds world-to-chord error. A nearest pixel
        // center is <=sqrt(.5) px from a point on that chord. rasterSegment
        // uses coverage=min(1,1.6/2+.5-distance), at pixel centers x+.5,y+.5.
        // Hence coverage>=1.3-sqrt(.5), and RGB<=ceil(255-217*coverage)=127
        // over white (or any darker fill). This does not assume a vertical
        // line, reuse the CAM-only 82 threshold, or grow quality/search probes.
        const steps = Math.max(4, Math.ceil(Math.abs(arc.t1 - arc.t0) / (Math.PI / 32)));
        const sagitta = Math.hypot(...arc.u) * scale * (1 - Math.cos(Math.abs(arc.t1 - arc.t0) / (2 * steps)));
        const pixelBudget = sagitta + Math.SQRT1_2 + carrierTolerance * scale;
        assert.ok(pixelBudget < 2, 'the source-derived raster budget must remain below two pixels at both declared sizes');
        const channelLimit = Math.ceil(255 - (255 - 38) * (1.3 - Math.SQRT1_2)), px = ox + point[0] * scale, py = oy - point[1] * scale;
        const search = Math.ceil(pixelBudget); let ink = false;
        for (let y = Math.floor(py) - search; y <= Math.floor(py) + search; y++) for (let x = Math.floor(px) - search; x <= Math.floor(px) + search; x++) {
          if (Math.hypot(x + .5 - px, y + .5 - py) > pixelBudget) continue;
          const pixel = png.pixel(x, y); if (pixel?.every(channel => channel <= channelLimit)) ink = true;
        }
        assert.equal(ink, true, `tooth ${i + 1} needs black CPU ink at ${render.width}x${render.height}; blue fill alone cannot pass`);
      }
    }
  }
});
