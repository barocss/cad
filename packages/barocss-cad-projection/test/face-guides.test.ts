import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { evaluateCadPart, tessellateBrep, subdBrep } from '@barocss/cad';
import { buildSubdHousing } from '../examples/robot-cable-tubes.js';
import { projectBreps, projectFourViews, projectGeometry, projectGeometryFourViews, renderSvg, renderPng, curvePoints, type ProjectionCamera, type ProjectionDocument } from '../src/index.js';

const camera: ProjectionCamera = { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] };

test('illustrative SubD normal-region guides preserve sampled provenance on all four projection routes', async () => {
  const radians = 12 * Math.PI / 180;
  const housing = buildSubdHousing('housing', { origin: [0, 0, 0], direction: [Math.cos(radians), 0, Math.sin(radians)] }).brep;
  const original = JSON.stringify(housing), items = [{ id: 'housing', kind: 'brep' as const, brep: housing }];
  const mesh = tessellateBrep(housing, { segmentsPerQuarter: 12 });
  const nativeEdges = new Map(housing.edges.map(edge => [edge.name ?? edge.id, edge]));
  const loopFaces = new Map(housing.loops.map(loop => [loop.id, loop.face]));
  const sourceFaces = new Map(housing.edges.map(edge => [edge.id, new Set(housing.coedges.filter(use => use.edge === edge.id).map(use => loopFaces.get(use.loop)))]));
  const routes: { name: string; prefix: string; views: number; run: (faceGuides?: boolean) => ProjectionDocument }[] = [
    { name: 'native single', prefix: '', views: 1, run: faceGuides => projectBreps([housing], { camera, ...(faceGuides === undefined ? {} : { faceGuides }) }) },
    { name: 'native four', prefix: '', views: 4, run: faceGuides => projectFourViews([housing], faceGuides === undefined ? {} : { faceGuides }) },
    { name: 'mixed single', prefix: 'housing/', views: 1, run: faceGuides => projectGeometry(items, { camera, ...(faceGuides === undefined ? {} : { faceGuides }) }) },
    { name: 'mixed four', prefix: 'housing/', views: 4, run: faceGuides => projectGeometryFourViews(items, faceGuides === undefined ? {} : { faceGuides }) },
  ];
  for (const route of routes) {
    const unchanged = route.run(), off = route.run(false), on = route.run(true);
    assert.deepEqual(off, unchanged, `${route.name}: explicit false preserves the entire default result`);
    assert.equal(on.views.length, route.views);
    const boundaries = on.views.flatMap(view => view.projection.edges.filter(edge => edge.faceGuide).map(edge => ({ edge, projection: view.projection })));
    assert.ok(boundaries.length > 0, `${route.name}: sampled logical face guides are retained`);
    assert.ok(boundaries.some(({ edge }) => edge.pieces.some(piece => piece.ink !== false && piece.visible)), `${route.name}: at least one guide contributes visible ink`);
    assert.ok(unchanged.views.every(view => view.projection.edges.every(edge => !edge.faceGuide)));
    assert.ok(boundaries.some(({ edge }) => edge.guideSource?.kind === 'normal-region-guide'));
    for (const { edge: boundary, projection } of boundaries) {
      const provenance = boundary.guideSource;
      assert.ok(provenance, 'every optional curve records its geometric origin');
      assert.equal(provenance.bodyIndex, 0);
      if (provenance.kind === 'native-tangent-join') {
        const source = nativeEdges.get(boundary.name.slice(route.prefix.length));
        assert.ok(source, `${route.name}: a native tangent join retains an actual B-rep edge`);
        assert.ok(sourceFaces.get(source.id)!.size >= 2);
      } else {
        assert.equal(provenance.kind, 'normal-region-guide');
        assert.equal(provenance.sampling, 'tessellation');
        const faceName = provenance.face.slice(route.prefix.length), face = housing.faces.find(candidate => (candidate.name ?? candidate.id) === faceName);
        assert.ok(face && face.surface.kind === 'surface');
        const [directionA, directionB] = provenance.directions;
        assert.ok(Math.abs(Math.hypot(...directionA) - 1) < 1e-8 && Math.abs(Math.hypot(...directionB) - 1) < 1e-8);
        const dot = (a: readonly number[], b: readonly number[]) => a.reduce((sum, value, k) => sum + value * b[k], 0);
        assert.ok(Math.abs(dot(directionA, directionB)) < 1e-8, 'this supported box fixture derives adjacent dominant directions');
        const triangles = mesh.faces.filter(meshFace => meshFace.faceId === face.id).flatMap(meshFace => {
          const output: { points: number[][] }[] = [];
          for (let at = meshFace.indexOffset; at < meshFace.indexOffset + meshFace.indexCount; at += 3) {
            const indices = [mesh.indices[at], mesh.indices[at + 1], mesh.indices[at + 2]];
            output.push({ points: indices.map(index => [...mesh.positions.subarray(index * 3, index * 3 + 3)]) });
          }
          return output;
        });
        assert.ok(triangles.length > 0);
        const barycentric = (point: readonly number[], triangle: readonly (readonly number[])[]) => {
          const [a, b, c] = triangle, u = b.map((n, k) => n - a[k]), v = c.map((n, k) => n - a[k]), w = point.map((n, k) => n - a[k]);
          const uu = dot(u, u), uv = dot(u, v), vv = dot(v, v), uw = dot(u, w), vw = dot(v, w), denominator = uu * vv - uv * uv;
          if (Math.abs(denominator) < 1e-24) return null;
          const beta = (vv * uw - uv * vw) / denominator, gamma = (uu * vw - uv * uw) / denominator, alpha = 1 - beta - gamma;
          const reconstructed = a.map((n, k) => alpha * n + beta * b[k] + gamma * c[k]);
          return { weights: [alpha, beta, gamma], inside: alpha >= -1e-7 && beta >= -1e-7 && gamma >= -1e-7, distance: Math.hypot(...point.map((n, k) => n - reconstructed[k])) };
        };
        assert.ok(boundary.ends);
        for (const endpoint of boundary.ends) assert.ok(triangles.some(triangle => {
          const bary = barycentric(endpoint, triangle.points);
          if (!bary?.inside || bary.distance > 1e-7) return false;
          return true;
        }), 'guide endpoints lie on the referenced actual tessellation');
        const projected = triangles.map(triangle => triangle.points.map(point => [dot(point, projection.right), dot(point, projection.up), 0]));
        const segmentDistance = (point: readonly number[], a: readonly number[], b: readonly number[]) => {
          const dx = b[0] - a[0], dy = b[1] - a[1], length2 = dx * dx + dy * dy;
          const t = length2 ? Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / length2)) : 0;
          return Math.hypot(point[0] - a[0] - t * dx, point[1] - a[1] - t * dy);
        };
        for (const piece of boundary.pieces) for (const point of curvePoints(piece.curve)) assert.ok(projected.some(triangle => {
          const bary = barycentric([point[0], point[1], 0], triangle);
          return bary?.inside && bary.distance < 1e-7 || triangle.some((a, i) => segmentDistance(point, a, triangle[(i + 1) % 3]) < 1e-7);
        }), `${route.name}: projected guide ink stays on its referenced sampled surface`);
      }
      assert.ok(!boundary.tangent, 'the guide flag retains separate tangent-edge metadata');
    }
    assert.doesNotMatch(renderSvg(on, { hiddenLines: false }), /stroke-dasharray|<text|<foreignObject/);
    assert.equal(renderSvg(off), renderSvg(unchanged));
    if (route.name === 'mixed single') {
      assert.deepEqual(await renderPng(off), await renderPng(unchanged));
      assert.notEqual(renderSvg(on), renderSvg(off));
    }
  }
  assert.equal(JSON.stringify(housing), original);
});


test('the option does not expose analytic cylinder splits or a planar mesh diagonal', () => {
  const brep = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
    { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5 },
    { id: 'e', kind: 'extrude', sketch: 's', height: 10 },
  ] }).outputs[0].brep;
  assert.deepEqual(projectBreps([brep], { camera, faceGuides: true }), projectBreps([brep], { camera }));
  const items = [{ id: 'sheet', kind: 'mesh' as const, positions: [0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0], indices: [0, 1, 2, 0, 2, 3], open: true }];
  assert.deepEqual(projectGeometry(items, { camera, faceGuides: true }), projectGeometry(items, { camera }));
  const rounded = subdBrep({ positions: [-2, -2, -2, 2, -2, -2, 2, 2, -2, -2, 2, -2, -2, -2, 2, 2, -2, 2, 2, 2, 2, -2, 2, 2], faces: [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [3, 7, 6, 2], [0, 4, 7, 3], [1, 2, 6, 5]] }, { id: 'no-flat-directions' });
  assert.deepEqual(projectBreps([rounded], { camera, faceGuides: true }), projectBreps([rounded], { camera }), 'a smooth eight-vertex cube has no qualifying coefficient-flat directions');

});


test('semantic region lines are lighter and thinner in SVG and CPU PNG, with hidden lines off', async () => {
  const document: ProjectionDocument = { views: [{ id: 'style', projection: {
    right: [1, 0, 0], up: [0, 1, 0], toward: [0, 0, 1], min: [0, 0], max: [100, 100], edges: [
      { name: 'outline-horizontal', kind: 'line', ends: null, circle: null, pieces: [{ visible: true, curve: { kind: 'line', a: [0, 25], b: [100, 25] } }] },
      { name: 'outline-vertical', kind: 'line', ends: null, circle: null, pieces: [{ visible: true, curve: { kind: 'line', a: [50, 0], b: [50, 100] } }] },
      { name: 'region', kind: 'line', faceGuide: true, guideSource: { kind: 'native-tangent-join', bodyIndex: 0 }, ends: null, circle: null, pieces: [{ visible: true, curve: { kind: 'line', a: [0, 75], b: [100, 75] } }] },
      { name: 'hidden-region', kind: 'line', faceGuide: true, guideSource: { kind: 'native-tangent-join', bodyIndex: 0 }, ends: null, circle: null, pieces: [{ visible: false, curve: { kind: 'line', a: [0, 50], b: [100, 50] } }] },
    ],
  } }], diagnostics: [] };
  const options = { width: 120, height: 120, padding: 10, hiddenLines: false };
  const svg = renderSvg(document, options);
  assert.match(svg, /data-edge="region" stroke="#6f7580" stroke-width="0.9"/);
  assert.match(svg, /stroke="#1e2026" stroke-width="1.6"/);
  assert.doesNotMatch(svg, /stroke-dasharray|data-edge="hidden-region"/);
  assert.ok(svg.indexOf('data-edge="region"') < svg.indexOf('data-edge="outline-vertical"'), 'dark outlines remain above region lines');
  const bytes = await renderPng(document, options), view = new DataView(bytes.buffer, bytes.byteOffset), parts: Uint8Array[] = [];
  for (let at = 8; at < bytes.length;) {
    const length = view.getUint32(at), name = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (name === 'IDAT') parts.push(bytes.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  const raw = inflateSync(Buffer.concat(parts)), pixel = (x: number, y: number) => [...raw.subarray(y * 361 + 1 + x * 3, y * 361 + 1 + x * 3 + 3)];
  assert.deepEqual(pixel(40, 35), [190, 193, 198], 'CPU gray and 0.9-pixel antialias coverage match the SVG region pen');
  assert.deepEqual(pixel(40, 85), [75, 77, 81], 'ordinary 1.6-pixel dark pen is preserved');
  assert.deepEqual(pixel(40, 60), [255, 255, 255], 'hidden semantic ink stays absent');
  assert.ok(pixel(60, 35)[0] <= pixel(40, 85)[0], 'a crossing semantic line does not lighten the dark outline');
});
