import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { brepMassProperties, checkBrep, classifyPointInFacets, evaluateSurface, faceGeometry, facetBrepFromTriangles, surfaceDomain, tessellateBrep } from '@barocss/cad';
import { projectBreps, projectFourViews, projectGeometry, renderPng, renderSvg, type ProjectionDocument } from '../src/index.js';
import { booleanCaseIds, booleanSemanticCaseIds, buildBooleanCase, evaluateBooleanSemanticCase } from '../examples/boolean-fixtures.js';
const volumes: Record<typeof booleanCaseIds[number], number> = {
  'planar-union': 6000, 'planar-difference': 3000, 'planar-intersect': 1500,
  'analytic-difference': 4000 - 180 * Math.PI, 'analytic-union': 4000 + 180 * Math.PI,
  'analytic-intersect': 8 * (3 * Math.sqrt(91) + 100 * Math.asin(.3)),
  'facet-difference': 8000 - 180 * Math.PI, 'facet-union': 8000 + 45 * Math.PI, 'facet-intersect': 36 * Math.PI,
  'authored-analytic-difference': 4000 - 180 * Math.PI, 'authored-analytic-union': 4000 + 180 * Math.PI,
  'authored-analytic-intersect': 8 * (3 * Math.sqrt(91) + 100 * Math.asin(.3)),
  'authored-facet-difference': 8000 - 180 * Math.PI, 'authored-facet-union': 8000 + 45 * Math.PI, 'authored-facet-intersect': 36 * Math.PI,
};
function image(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), chunks: Uint8Array[] = [];
  for (let at = 8; at < bytes.length;) {
    const size = view.getUint32(at), name = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (name === 'IDAT') chunks.push(bytes.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  const width = view.getUint32(16), height = view.getUint32(20), rows = inflateSync(Buffer.concat(chunks));
  return { width, height, pixel(x: number, y: number) { const at = y * (1 + width * 3) + 1 + x * 3; return [...rows.subarray(at, at + 3)]; }, colorCount(color: string) {
    const target = parseInt(color.slice(1), 16); let count = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const at = y * (1 + width * 3) + 1 + x * 3; if (((rows[at] << 16) | (rows[at + 1] << 8) | rows[at + 2]) === target) count++; }
    return count;
  } };
}
async function sample(document: ProjectionDocument, points: readonly (readonly [number, number])[]) {
  const render = { width: 320, height: 240, padding: 16 }, png = image(await renderPng(document, render)), p = document.views[0].projection;
  const dx = p.max[0] - p.min[0], dy = p.max[1] - p.min[1], scale = Math.min((render.width - 32) / dx, (render.height - 32) / dy);
  const ox = (render.width - dx * scale) / 2 - p.min[0] * scale, oy = (render.height + dy * scale) / 2 + p.min[1] * scale;
  return points.map(([x, y]) => png.pixel(Math.floor(ox + x * scale), Math.floor(oy - y * scale)));
}
const close = (actual: number, expected: number, relative = 1e-7) => assert.ok(Math.abs(actual - expected) <= relative * Math.max(1, Math.abs(expected)), `${actual} differs from ${expected}`);

for (const id of booleanCaseIds) test(`${id}: actual native material, topology, sampled point probes and CPU/vector views`, async () => {
  const fixture = buildBooleanCase(id), before = JSON.stringify([fixture.brep, ...fixture.metadata.inputBreps]), native = checkBrep(fixture.brep);
  assert.equal(native.valid, true); assert.equal(fixture.brep.bodies.length, 1); assert.equal(fixture.brep.shells.length, 1);
  assert.ok(fixture.brep.shells.every(shell => shell.closed));
  assert.deepEqual(native.topology.map(body => body.genus), [fixture.operation === 'difference' ? 1 : 0]);
  close(brepMassProperties(fixture.brep, 1).volume, volumes[id], fixture.group === 'analytic' ? 2e-4 : fixture.group === 'facet' ? 1e-9 : 1e-10);
  assert.equal(fixture.metadata.inputUnchanged, true);
  assert.deepEqual(fixture.camera, { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] });
  if (id.startsWith('authored-')) {
    assert.equal(fixture.metadata.route.api, 'evaluateCadPart');
    assert.equal(fixture.metadata.route.authoredKind, fixture.operation === 'intersection' ? 'intersect' : fixture.operation);
    assert.equal(fixture.metadata.features?.at(-1)?.kind, fixture.metadata.route.authoredKind);
    const dispatch = fixture.metadata.dispatchEvidence; assert.ok(dispatch);
    assert.equal(dispatch.sourcePredicateMatched, true); assert.equal(dispatch.booleanCalls, 1); assert.equal(dispatch.planarBooleanCalls, 0);
    assert.equal(dispatch.engine, fixture.group === 'facet' ? 'facet-F2' : 'analytic');
    assert.equal(dispatch.resultFamily, fixture.group === 'facet' ? 'mesh' : 'analytic-boolean');
    if (fixture.group === 'facet') { assert.ok(dispatch.operands[0].facets > 0); assert.equal(dispatch.operands[1].facets, 0); }
    else { assert.ok(dispatch.operands.every(operand => !operand.facets)); assert.ok(dispatch.operands.some(operand => operand.cylinders > 0)); assert.ok(dispatch.operands.some(operand => operand.representation !== 'upright')); }
    for (const operand of dispatch.operands) for (const side of ['min', 'max'] as const) for (let k = 0; k < 3; k++) close(operand.bounds[side][k], operand.expectedBounds[side][k], 1e-10);
    const inputs = fixture.metadata.inputBreps, isIntersection = fixture.operation === 'intersection';
    const inputVolumes = fixture.group === 'analytic' ? isIntersection ? [2000 * Math.PI, 960] : [4000, (fixture.operation === 'union' ? 270 : 198) * Math.PI] : [8000, (isIntersection ? 288 : fixture.operation === 'union' ? 90 : 270) * Math.PI];
    inputs.forEach((input, i) => close(brepMassProperties(input, 1).volume, inputVolumes[i], 1e-8));
    if (fixture.group === 'facet' && isIntersection) {
      for (const face of inputs[1].faces) {
        assert.equal(face.surface.kind, 'surface'); if (face.surface.kind !== 'surface') continue;
        const domain = surfaceDomain(face.surface);
        for (const u of [.17, .41, .83]) for (const v of [.23, .67]) {
          const point = evaluateSurface(face.surface, domain.u[0] + u * (domain.u[1] - domain.u[0]), domain.v[0] + v * (domain.v[1] - domain.v[0]));
          close(Math.hypot(point[0] - 20, point[1] - 20, point[2] - 20), 6, 1e-9);
        }
      }
    } else {
      const cylinder = inputs[fixture.group === 'analytic' && isIntersection ? 0 : 1].faces.map(face => faceGeometry(face)).filter(geometry => geometry.kind === 'cylinder');
      assert.ok(cylinder.length > 0);
      const axis = fixture.group === 'analytic' && !isIntersection ? 0 : 2, line = fixture.group === 'analytic' ? isIntersection ? [0, 0, 0] : [0, 10, fixture.operation === 'union' ? 10 : 5] : [10, 10, 0];
      for (const surface of cylinder) { close(surface.r, fixture.group === 'analytic' && isIntersection ? 10 : 3); close(Math.abs(surface.a[axis]), 1); for (let k = 0; k < 3; k++) if (k !== axis) close(surface.c[k], line[k]); }
    }
    if (fixture.group === 'facet') {
      const meshFeature = fixture.metadata.features!.find(feature => feature.kind === 'mesh'); assert.ok(meshFeature && meshFeature.kind === 'mesh');
      assert.equal(meshFeature.positions.length / 3, 98); assert.equal(meshFeature.indices.length / 3, 192);
      let nativeTriangles = 0;
      for (const face of inputs[0].faces) {
        assert.equal(face.surface.kind, 'facets'); if (face.surface.kind !== 'facets') continue;
        nativeTriangles += face.surface.indices.length / 3;
        for (const value of face.surface.positions) assert.ok([0, 5, 10, 15, 20].includes(value), 'actual cube vertices stay on the admitted exact lattice');
      }
      assert.equal(nativeTriangles, 192); assert.equal(fixture.metadata.inputGeometryProof?.mesh?.triangleCoordinatesExact, true);
    }
  }
  // Classification uses the actual output tessellation; probes are away from its boundaries.
  // This sampled test oracle is not supplied to the projector as replacement geometry.
  const mesh = tessellateBrep(fixture.brep, { segmentsPerQuarter: 16 }), sampled = facetBrepFromTriangles(mesh.positions, mesh.indices, { id: 'point-oracle' });
  assert.equal(checkBrep(sampled).valid, true); assert.ok(sampled.shells.every(shell => shell.closed));
  for (const probe of fixture.metadata.pointProbes) assert.equal(classifyPointInFacets(sampled, probe.point), probe.inside ? 'inside' : 'outside', probe.note);
  const document = projectBreps([fixture.brep], { camera: fixture.camera, fills: fixture.fillSelections });
  assert.equal(document.views.length, 1); assert.equal(document.views[0].id, 'camera');
  const pieces = document.views[0].projection.edges.flatMap(edge => edge.pieces).filter(piece => piece.ink !== false);
  assert.ok(pieces.some(piece => piece.visible)); assert.ok(pieces.some(piece => !piece.visible));
  if (fixture.group === 'facet') {
    assert.ok(fixture.metadata.faceKinds.facets > 0);
    assert.ok(pieces.some(piece => piece.curve.kind === 'polyline'));
    assert.ok(document.diagnostics.some(diagnostic => diagnostic.code === 'POLYLINE_APPROXIMATION'));
    assert.ok(fixture.metadata.approximationNotes.some(note => /polyline|chord/.test(note)));
  }
  const svg = renderSvg(document, { width: 900, height: 700, padding: 40, hiddenLines: false });
  assert.doesNotMatch(svg, /stroke-dasharray|<image|data:image|<text/);
  for (const [width, height, padding] of [[900, 700, 40], [320, 240, 16]]) {
    const png = image(await renderPng(document, { width, height, padding, hiddenLines: false }));
    assert.equal(png.width, width); assert.equal(png.height, height);
    if (width === 900) for (const color of new Set(fixture.fillSelections.map(selection => selection.color))) assert.ok(png.colorCount(color) > 10);
  }
  const sheet = projectFourViews([fixture.brep], { fills: fixture.fillSelections });
  assert.deepEqual(sheet.views.map(view => view.id), ['front', 'top', 'right', 'iso']);
  const png = image(await renderPng(sheet)); assert.equal(png.width, 1000); assert.equal(png.height, 1000);
  assert.doesNotMatch(renderSvg(sheet), /stroke-dasharray|<image|data:image|<text/);
  if (fixture.operation === 'difference') {
    const view = sheet.views.find(view => view.id === (fixture.group === 'analytic' ? 'right' : 'top'))!;
    const points: [number, number][] = fixture.group === 'planar' ? [[5, -15], [-2, -15]] : fixture.group === 'analytic' ? [[10, 5], [2, 5]] : [[10, 10], [2, 10]];
    assert.deepEqual(await sample({ ...sheet, views: [view] }, points), [[255, 255, 255], [254, 215, 170]], 'a real through-opening remains white while actual stock stays orange');
    if (fixture.group === 'analytic') {
      const rings = new Map<string, number>();
      for (const edge of view.projection.edges) if (edge.circle && Math.abs(edge.circle.radius - 3) < 1e-7 && Math.abs(edge.circle.center[1] - 10) < 1e-7 && Math.abs(edge.circle.center[2] - 5) < 1e-7) {
        const center = [view.projection.right, view.projection.up].map(axis => edge.circle!.center.reduce((sum, n, k) => sum + n * axis[k], 0));
        for (const piece of edge.pieces) if (piece.visible && piece.ink !== false && piece.curve.kind === 'arc') {
          close(piece.curve.center[0], center[0]); close(piece.curve.center[1], center[1]);
          const key = edge.circle.center[0].toFixed(6); rings.set(key, (rings.get(key) ?? 0) + Math.abs(piece.curve.t1 - piece.curve.t0));
        }
      }
      assert.ok([...rings.values()].some(sweep => Math.abs(sweep - 2 * Math.PI) < 1e-7), 'a genuine radius3 circular bore rim retains a complete analytic ring');
      assert.match(renderSvg({ ...sheet, views: [view] }), / A 1 1 /);
    }
  }
  assert.equal(JSON.stringify([fixture.brep, ...fixture.metadata.inputBreps]), before);
});

for (const id of booleanSemanticCaseIds) test(`${id}: explicit Boolean output-count and refusal semantics`, async () => {
  const result = evaluateBooleanSemanticCase(id), before = JSON.stringify(result.outputs);
  assert.equal(result.outputs.length, result.expectedOutputCount);
  if (result.expected.outcome === 'refusal') {
    assert.equal(result.outputs.length, 0); assert.ok(result.error);
    assert.equal(result.error.category, result.expected.category); assert.match(result.error.message, new RegExp(result.expected.messagePattern!));
  } else {
    assert.equal(result.error, undefined); close(result.actualVolume, result.expected.volume!); assert.equal(result.actualBodies, result.expected.bodies);
    const items = result.outputs.length ? result.outputs.map((brep, index) => ({ id: `${id}-${index}`, kind: 'brep' as const, brep })) : [{ id, kind: 'empty' as const, reason: 'The authored Boolean returned no material.' }];
    const projected = projectGeometry(items, { camera: result.camera });
    assert.equal(projected.complete, true); assert.equal(projected.partial, false);
    if (result.expected.outcome === 'empty') { assert.ok(projected.coverage.every(item => item.status === 'empty' && !item.skipped)); assert.doesNotMatch(renderSvg(projected), /<path|<image|<text/); }
    if (id === 'disjoint-union' || id === 'multi-body-difference') { assert.equal(result.outputs.length, 1); assert.equal(result.outputs[0].bodies.length, 2); assert.ok(projected.views[0].projection.edges.length > 0); }
    if (id === 'native-empty-intersection') { assert.equal(result.outputs.length, 1); assert.ok(Object.values(checkBrep(result.outputs[0]).counts).every(count => count === 0)); }
    if (id === 'disjoint-difference') for (let axis = 0; axis < 3; axis++) { close(Math.min(...result.outputs[0].vertices.map(vertex => vertex.point[axis])), 0); close(Math.max(...result.outputs[0].vertices.map(vertex => vertex.point[axis])), 2); }
    if (id === 'multi-body-difference') {
      const split = projectBreps(result.outputs, { view: 'top', fills: [{ bodyIndex: 0, color: '#dbeafe' }] });
      assert.deepEqual(await sample(split, [[5, 5], [15, 5], [25, 5]]), [[219, 234, 254], [255, 255, 255], [219, 234, 254]], 'two retained bodies in one output preserve the actual removed gap');
    }
  }
  assert.equal(JSON.stringify(result.outputs), before);
});
