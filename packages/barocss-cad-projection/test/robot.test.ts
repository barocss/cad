import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildRobot, ROBOT_POSES } from '../examples/robot-fixture.js';
import { projectBreps, projectFourViews, renderPng, renderSvg, curvePoints, type ProjectionDocument, type BrepProjection } from '../src/index.js';
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function canonical(document: ProjectionDocument) {
  const rounded = (value: unknown): unknown => typeof value === 'number' ? Math.round(value * 1e7) / 1e7 : Array.isArray(value) ? value.map(rounded) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rounded(v)])) : value;
  return document.views.map(({ id, projection }) => ({ id, min: rounded(projection.min), max: rounded(projection.max), edges: projection.edges.map(edge => ({ name: edge.name, pieces: edge.pieces.map(piece => rounded(piece)) })).sort((a, b) => a.name.localeCompare(b.name)) }));
}
function visibleLength(projection: BrepProjection) {
  return strokeLength(projection, true);
}
function strokeLength(projection: BrepProjection, visible: boolean) {
  return new Map(projection.edges.map(edge => [edge.name, edge.pieces.filter(p => p.ink !== false && p.visible === visible).reduce((length, piece) => {
    const points = curvePoints(piece.curve);
    return length + points.slice(1).reduce((sum, point, i) => sum + Math.hypot(point[0] - points[i][0], point[1] - points[i][1]), 0);
  }, 0)]));
}
function dimensions(bytes: Uint8Array) {
  assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return [view.getUint32(16), view.getUint32(20)];
}

test('21-part articulated robot: three poses, four finite views, analytic curves and source identity', async () => {
  const silhouettes: string[] = [];
  for (const pose of ROBOT_POSES) {
    const fixture = buildRobot(pose), before = hash(fixture.breps);
    assert.equal(fixture.parts.length, 21);
    assert.equal(new Set(fixture.prefixes).size, 21);
    const document = projectFourViews(fixture.breps, { prefixes: fixture.prefixes });
    assert.deepEqual(document.views.map(view => view.id), ['front', 'top', 'right', 'iso']);
    for (const { id, projection } of document.views) {
      assert.ok([...projection.min, ...projection.max].every(Number.isFinite));
      assert.ok(projection.max.every((v, i) => v > projection.min[i]));
      const names = projection.edges.map(edge => edge.name);
      assert.equal(new Set(names).size, names.length);
      assert.ok(names.every(name => fixture.prefixes.some(prefix => name.startsWith(prefix))));
      const pieces = projection.edges.flatMap(edge => edge.pieces).filter(piece => piece.ink !== false);
      assert.ok(pieces.some(piece => piece.visible));
      assert.ok(pieces.some(piece => !piece.visible));
      assert.ok(pieces.some(piece => piece.curve.kind === 'arc'));
      for (const edge of projection.edges) if (edge.pieces.some(piece => piece.curve.kind === 'polyline')) assert.ok(document.diagnostics.some(d => d.view === id && d.edge === edge.name && d.code === 'POLYLINE_APPROXIMATION'));
    }
    const svg = renderSvg(document);
    assert.ok(!svg.includes('stroke-dasharray="4 4"'));
    assert.match(renderSvg(document, { hiddenLines: true }), /stroke-dasharray="4 4"/);
    assert.ok(!svg.includes('<text'));
    assert.deepEqual(dimensions(await renderPng(document)), [1000, 1000]);
    const single = projectBreps(fixture.breps, { prefixes: fixture.prefixes, camera: { position: [320, -440, 280], target: [45, 0, 85], up: [0, 0, 1] } });
    assert.equal(single.views.length, 1);
    assert.deepEqual(dimensions(await renderPng(single)), [500, 500]);
    assert.deepEqual(dimensions(await renderPng(single, { width: 480, height: 360 })), [480, 360]);
    assert.notDeepEqual(await renderPng(single), await renderPng(single, { hiddenLines: true }));
    assert.equal(hash(fixture.breps), before, 'projection and rendering leave native inputs unchanged');
    silhouettes.push(hash(canonical(document)));
  }
  assert.equal(new Set(silhouettes).size, ROBOT_POSES.length, 'distinct poses change the projected output');
});

test('robot repeat is deterministic and matching prefixes preserve reversed-input identity', () => {
  const fixture = buildRobot('home'), document = projectBreps(fixture.breps, { prefixes: fixture.prefixes });
  assert.deepEqual(canonical(projectBreps(fixture.breps, { prefixes: fixture.prefixes })), canonical(document));
  const reversed = projectBreps([...fixture.breps].reverse(), { prefixes: [...fixture.prefixes].reverse() });
  assert.deepEqual(canonical(reversed), canonical(document));
});

test('assembled robot loses visible stroke length compared with components projected alone', () => {
  const fixture = buildRobot('home'), before = hash(fixture.breps);
  const together = projectBreps(fixture.breps, { prefixes: fixture.prefixes, view: 'iso' });
  const assembled = visibleLength(together.views[0].projection), assembledHidden = strokeLength(together.views[0].projection, false);
  let occludedEdges = 0;
  fixture.parts.forEach((part, index) => {
    const alone = projectBreps([part.brep], { prefixes: [fixture.prefixes[index]], view: 'iso' });
    const soloHidden = strokeLength(alone.views[0].projection, false);
    for (const [name, length] of visibleLength(alone.views[0].projection)) if (length - (assembled.get(name) ?? 0) > .01 && (assembledHidden.get(name) ?? 0) - (soloHidden.get(name) ?? 0) > .01) occludedEdges++;
  });
  assert.ok(occludedEdges > 0, 'other robot components occlude ink that is visible on the standalone component');
  assert.equal(hash(fixture.breps), before);
});
