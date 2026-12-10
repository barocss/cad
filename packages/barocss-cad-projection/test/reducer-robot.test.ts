import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { checkBrep } from '@barocss/cad';
import { checkPlacedSpurGears } from '@barocss/cad-parts';
import { buildReducerRobot } from '../examples/robot-reducer-fixture.js';
import { projectGeometry, renderPng, renderSvg } from '../src/index.js';

test('native reducer gears remain visible in the complete robot with selective opaque colors', async () => {
  const fixture = buildReducerRobot(), before = JSON.stringify(fixture.items);
  assert.deepEqual(fixture.camera, { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] });
  assert.equal(new Set(fixture.items.map(item => item.id)).size, fixture.items.length);
  assert.ok(fixture.items.some(item => item.kind === 'surface' && item.trims?.length));
  assert.ok(fixture.items.some(item => item.kind === 'mesh'));
  const gearIds = ['reducer-drive-gear', 'reducer-driven-gear'];
  const [drive, driven] = fixture.metadata.gearPair.placements;
  const pair = checkPlacedSpurGears(drive, driven, { mode: 'verdict', samples: 16 });
  assert.equal(pair.sweep.interference, false);
  assert.ok(pair.faceOverlap > 0 && pair.tipClearances.every(clearance => clearance > 0));
  assert.ok(Math.abs(pair.centerDistance - fixture.metadata.gearPair.centerDistance) < 1e-10);
  assert.equal(driven.spec.teeth / drive.spec.teeth, fixture.metadata.gearPair.ratio);
  const centers = fixture.metadata.gears.map(gear => gear.centerWorld);
  assert.ok(Math.abs(Math.hypot(...centers[0].map((value, k) => value - centers[1][k])) - pair.centerDistance) < 1e-10, 'actual world placements retain the checked center distance');
  for (const id of gearIds) {
    const item = fixture.items.find(item => item.id === id);
    assert.ok(item && item.kind === 'brep');
    const check = checkBrep(item.brep);
    assert.equal(check.valid, true, `${id} is actual valid native geometry`);
    assert.ok(item.brep.shells.every(shell => shell.closed));
    assert.ok(item.brep.bodies.every(body => body.kind === 'solid'));
    assert.ok(item.brep.edges.length > 70, 'the gear has a tooth profile, rather than a circular placeholder');
    assert.deepEqual(check.topology.map(body => body.genus), [1], 'the native gear retains a real shaft bore');
    const proof = fixture.metadata.gears.find(gear => gear.id === id)!;
    const radii = item.brep.vertices.map(vertex => {
      const delta = vertex.point.map((value, k) => value - proof.centerWorld[k]);
      const axial = delta.reduce((sum, value, k) => sum + value * proof.axisWorld[k], 0);
      return Math.sqrt(Math.max(0, delta.reduce((sum, value) => sum + value * value, 0) - axial * axial));
    });
    assert.ok(Math.abs(Math.max(...radii) - proof.report.dimensions.tipDiameter / 2) < 1e-6, 'actual native tooth tips match the gear specification');
    assert.ok(Math.abs(Math.min(...radii) - proof.spec.boreDiameter! / 2) < 1e-6, 'actual native bore matches the specified shaft diameter');
  }
  const options = { camera: fixture.camera, surfaceSegments: 16, chordTolerance: .03, segmentsPerQuarter: 12, faceGuides: true, fills: fixture.fills };
  const document = projectGeometry(fixture.items, options);
  assert.equal(document.complete, true); assert.equal(document.partial, false);
  assert.equal(document.views.length, 1); assert.equal(document.views[0].id, 'camera');
  assert.ok(document.coverage.every(item => item.status === 'projected'));
  for (const id of gearIds) {
    const coverage = document.coverage.find(item => item.id === id);
    assert.ok(coverage && coverage.views[0].visiblePieces > 5, `${id} exposes genuine gear ink with hidden rendering off`);
    const edges = document.views[0].projection.edges.filter(edge => edge.name.startsWith(`${id}/`) && !edge.faceGuide);
    assert.ok(edges.some(edge => edge.pieces.some(piece => piece.visible && piece.ink !== false)));
  }
  assert.ok(document.coverage.some(item => item.views.some(view => view.hiddenPieces > 0)), 'the full assembly still computes occlusion');
  const selected = document.fillSelections ?? [];
  assert.deepEqual(new Set(selected.map(selection => selection.item)), new Set(['reducer-housing', 'reducer-drive-gear']));
  assert.equal(selected.find(selection => selection.item === 'reducer-housing')?.color, '#dbeafe');
  assert.equal(selected.find(selection => selection.item === 'reducer-drive-gear')?.color, '#fed7aa');
  assert.deepEqual(new Set(document.views[0].fills?.map(fill => fill.color)), new Set(['#dbeafe', '#fed7aa']));
  const render = { width: 1400, height: 1100, padding: 50, hiddenLines: false, faceGuideStyle: 'illustration' } as const;
  const svg = renderSvg(document, render);
  assert.doesNotMatch(svg, /stroke-dasharray|<image|data:image|<text/);
  assert.deepEqual(new Set([...svg.matchAll(/<path fill="(#[0-9a-f]{6})"/g)].map(match => match[1])), new Set(['#dbeafe', '#fed7aa']));
  const bytes = await renderPng(document, render), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint32(16), 1400); assert.equal(view.getUint32(20), 1100);
  const chunks: Uint8Array[] = [];
  for (let at = 8; at < bytes.length;) {
    const size = view.getUint32(at), name = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (name === 'IDAT') chunks.push(bytes.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  const rows = inflateSync(Buffer.concat(chunks)), pixels = new Map<number, number>();
  for (let y = 0; y < 1100; y++) for (let x = 0; x < 1400; x++) {
    const at = y * (1400 * 3 + 1) + 1 + x * 3, rgb = (rows[at] << 16) | (rows[at + 1] << 8) | rows[at + 2];
    if (rgb === 0xdbeafe || rgb === 0xfed7aa) pixels.set(rgb, (pixels.get(rgb) ?? 0) + 1);
  }
  assert.ok((pixels.get(0xdbeafe) ?? 0) > 20); assert.ok((pixels.get(0xfed7aa) ?? 0) > 20);
  // Also verify fast Z-buffer raster fill mode (#860, #924) skips 2D vector fill clipping cleanly.
  const rasterDoc = projectGeometry(fixture.items, { ...options, fillMode: 'raster' });
  assert.equal(rasterDoc.complete, true);
  assert.equal(rasterDoc.views[0].fills, undefined);
  assert.ok(rasterDoc.views[0].rasterFills?.length);
  const rasterBytes = await renderPng(rasterDoc, render);
  assert.ok(rasterBytes.byteLength > 1000);
  assert.equal(JSON.stringify(fixture.items), before);
});
