import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, tessellateBrep, type Point } from '@barocss/cad';
import { buildMixedRobot } from '../examples/robot-mixed-fixture.js';
import { projectGeometry, renderPng, renderSvg } from '../src/index.js';

function assertAnnularCap(mesh: ReturnType<typeof tessellateBrep>, center: Point, normal: Point, innerRadius: number, outerRadius: number): void {
  const dot = (a: readonly number[], b: readonly number[]) => a.reduce((sum, n, k) => sum + n * b[k], 0);
  const seed: Point = Math.abs(normal[0]) < .8 ? [1, 0, 0] : [0, 1, 0];
  const perpendicular = seed.map((n, k) => n - dot(seed, normal) * normal[k]);
  const length = Math.hypot(...perpendicular), x = perpendicular.map(n => n / length);
  const y = [normal[1] * x[2] - normal[2] * x[1], normal[2] * x[0] - normal[0] * x[2], normal[0] * x[1] - normal[1] * x[0]];
  const triangles: [number, number][][] = [];
  const turn = (a: readonly number[], b: readonly number[], c: readonly number[]) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  for (let at = 0; at < mesh.indices.length; at += 3) {
    const points = [0, 1, 2].map(k => { const vertex = mesh.indices[at + k] * 3; return [mesh.positions[vertex] - center[0], mesh.positions[vertex + 1] - center[1], mesh.positions[vertex + 2] - center[2]]; });
    if (!points.every(point => Math.abs(dot(point, normal)) < 1e-7)) continue;
    const triangle = points.map(point => [dot(point, x), dot(point, y)] as [number, number]);
    if (Math.abs(turn(triangle[0], triangle[1], triangle[2])) > 1e-10) triangles.push(triangle);
  }
  assert.ok(triangles.length >= 2, 'the actual tessellation contains nondegenerate cap triangles in this endpoint plane');
  const covers = (point: readonly number[]) => triangles.some(([a, b, c]) => {
    const signs = [turn(a, b, point), turn(b, c, point), turn(c, a, point)];
    return signs.every(n => n >= -1e-10) || signs.every(n => n <= 1e-10);
  });
  assert.equal(covers([0, 0]), false, 'the cap does not close the bore center');
  for (let k = 0; k < 8; k++) {
    const angle = k * Math.PI / 4, atRadius = (radius: number) => [radius * Math.cos(angle), radius * Math.sin(angle)];
    assert.equal(covers(atRadius(innerRadius / 2)), false, 'the inner bore remains open away from its center');
    assert.equal(covers(atRadius((innerRadius + outerRadius) / 2)), true, 'the cap contains real annular wall material');
    assert.equal(covers(atRadius(outerRadius + .2)), false, 'the cap does not extend beyond the outer wall');
  }
}

test('attached tube/SubD robot: unchanged camera, real cable bores and SubD source, hidden rendering off', async () => {
  const fixture = buildMixedRobot(), before = JSON.stringify(fixture.items);
  assert.deepEqual(fixture.metadata.counts, { bodies: 23, curves: 0, trimmedSurfaces: 1, meshes: 1, total: 25, cableTubes: 2, cablePaths: 2, subdGeneratedBodies: 1 });
  assert.equal(fixture.items.length, 25);
  assert.equal(new Set(fixture.items.map(item => item.id)).size, 25);
  assert.deepEqual(fixture.camera, { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] });
  assert.ok(!fixture.items.some(item => item.kind === 'curve'), 'source cable paths are construction data, not overlaid centerline ink');
  assert.ok(!fixture.items.some(item => item.id === 'gripper'), 'the original gripper box is replaced');
  for (const [index, id] of ['upper-cable-tube', 'fore-cable-tube'].entries()) {
    const item = fixture.items.find(value => value.id === id);
    assert.ok(item && item.kind === 'brep');
    const proof = fixture.metadata.cables[index];
    assert.equal(proof.generator, 'sweepSolid');
    assert.equal(proof.sourceFamily, item.brep.source?.family);
    assert.equal(proof.endCondition, 'open-bore-with-annular-end-rims');
    assert.ok(proof.outerRadius > proof.innerRadius && proof.innerRadius > 0);
    assert.ok(Math.abs(proof.wall - (proof.outerRadius - proof.innerRadius)) < 1e-12);
    const report = checkBrep(item.brep);
    assert.equal(report.valid, true);
    assert.equal(item.brep.bodies.length, 1);
    assert.ok(item.brep.bodies.every(body => body.kind === 'solid'));
    assert.ok(item.brep.shells.every(shell => shell.closed));
    assert.deepEqual(report.topology.map(body => body.genus), [1], 'the closed wall has a genuine through bore');
    const mesh = tessellateBrep(item.brep);
    assertAnnularCap(mesh, proof.start, proof.startTangent, proof.innerRadius, proof.outerRadius);
    assertAnnularCap(mesh, proof.end, proof.endTangent, proof.innerRadius, proof.outerRadius);
    for (const center of [proof.start, proof.end]) {
      const radii: number[] = item.brep.vertices.map(vertex => Math.hypot(...vertex.point.map((value, k) => value - center[k])));
      assert.ok(radii.some(radius => Math.abs(radius - proof.outerRadius) < 1e-7));
      assert.ok(radii.some(radius => Math.abs(radius - proof.innerRadius) < 1e-7));
    }
  }
  assert.equal(fixture.metadata.tubeAttachments.length, 2);
  for (const [index, attachment] of fixture.metadata.tubeAttachments.entries()) {
    const proof = fixture.metadata.cables[index];
    for (const [end, tangent] of [[attachment.start, proof.startTangent], [attachment.end, proof.endTangent]] as const) {
      assert.ok(end.burialDepth > 0);
      assert.ok(Math.abs(end.center[1] - end.surfaceY - end.burialDepth) < 1e-10);
      assert.ok(Math.abs(tangent[0]) < 1e-12 && Math.abs(tangent[2]) < 1e-12);
      assert.ok(Math.abs(Math.abs(tangent[1]) - 1) < 1e-12, 'annular cuts are parallel to the mating Y face');
    }
    assert.deepEqual(attachment.start.center, proof.start);
    assert.deepEqual(attachment.end.center, proof.end);
  }
  const ports = fixture.metadata.elbowPorts;
  const portSpacing = Math.hypot(...ports.upper.map((value, k) => value - ports.fore[k]));
  const radiusSum = fixture.metadata.cables[0].outerRadius + fixture.metadata.cables[1].outerRadius;
  assert.ok(Math.abs(portSpacing - ports.spacing) < 1e-10);
  assert.ok(portSpacing >= radiusSum + 1, 'separate elbow tubes have at least 1 mm wall-to-wall clearance');
  assert.ok(Math.abs(ports.clearance - (portSpacing - radiusSum)) < 1e-10);
  // Derive the actual cover front polygon from its raw mesh; each complete port disk must fit inside it.
  const cover = fixture.items.find(item => item.id === 'elbow-gearbox-cover');
  assert.ok(cover && cover.kind === 'mesh');
  const faceY = fixture.metadata.tubeAttachments[0].end.surfaceY, front: number[][] = [];
  for (let k = 0; k < cover.positions.length; k += 3) if (Math.abs(cover.positions[k + 1] - faceY) < 1e-10) front.push([cover.positions[k], cover.positions[k + 2]]);
  const center = [0, 1].map(k => front.reduce((sum, point) => sum + point[k], 0) / front.length);
  const polygon = front.filter(point => Math.hypot(point[0] - center[0], point[1] - center[1]) > 1).sort((a, b) => Math.atan2(a[1] - center[1], a[0] - center[0]) - Math.atan2(b[1] - center[1], b[0] - center[0]));
  assert.equal(polygon.length, 6);
  for (const [index, port] of [ports.upper, ports.fore].entries()) for (let k = 0; k < polygon.length; k++) {
    const a: readonly number[] = polygon[k], b: readonly number[] = polygon[(k + 1) % polygon.length], dx: number = b[0] - a[0], dz: number = b[1] - a[1];
    const clearance: number = (dx * (port[2] - a[1]) - dz * (port[0] - a[0])) / Math.hypot(dx, dz);
    assert.ok(clearance >= fixture.metadata.cables[index].outerRadius + .5, 'the entire elbow port disk stays inside the actual cover front face');
  }
  const housing = fixture.items.find(item => item.id === 'subd-gripper-housing');
  assert.ok(housing && housing.kind === 'brep');
  assert.equal(housing.brep.source?.family, 'subd');
  assert.equal(fixture.metadata.subd.generator, 'subdBrep');
  assert.equal(fixture.metadata.subd.sourceFamily, 'subd');
  assert.equal(fixture.metadata.subd.cageQuadCount, fixture.metadata.subd.cage.faces.length);
  assert.ok(fixture.metadata.subd.cage.faces.every(face => face.length === 4));
  assert.ok(fixture.metadata.subd.cage.faces.length > 6);
  assert.equal(checkBrep(housing.brep).valid, true);
  const document = projectGeometry(fixture.items, { camera: fixture.camera, surfaceSegments: 16, chordTolerance: .03 });
  assert.equal(document.complete, true); assert.equal(document.partial, false);
  assert.deepEqual(document.views.map(view => view.id), ['camera']);
  assert.ok(document.coverage.every(receipt => receipt.status === 'projected'));
  for (const kind of ['brep', 'surface', 'mesh']) assert.ok(document.coverage.filter(receipt => receipt.kind === kind).reduce((sum, receipt) => sum + receipt.views.reduce((n, view) => n + view.visiblePieces, 0), 0) > 0, `${kind} contributes visible ink to the same camera image`);
  for (const id of ['upper-cable-tube', 'fore-cable-tube', 'subd-gripper-housing', 'upper-vented-guard', 'elbow-gearbox-cover']) assert.ok(document.coverage.find(receipt => receipt.id === id)!.views[0].visiblePieces > 0, `${id} remains visible as an attached robot component`);
  for (const [index, attachment] of fixture.metadata.tubeAttachments.entries()) {
    const proof = fixture.metadata.cables[index], prefix = `${attachment.id}/`;
    for (const end of [attachment.start, attachment.end]) {
      const capEdges = document.views[0].projection.edges.filter(edge => edge.name.startsWith(prefix) && edge.ends && edge.ends.every(point => Math.abs(point[1] - end.center[1]) < 1e-7 && Math.hypot(...point.map((value, k) => value - end.center[k])) <= proof.outerRadius + 1e-6));
      assert.ok(capEdges.length > 0, 'the test identifies actual source annular-rim edges');
      assert.ok(capEdges.every(edge => edge.pieces.every(piece => piece.ink === false || !piece.visible)), 'buried annular end cuts do not appear as exposed hooks in this assembled camera view');
    }
  }
  assert.ok(document.coverage.some(receipt => receipt.views[0].hiddenPieces > 0), 'occlusion metadata is retained despite hidden rendering being disabled');
  assert.ok(document.coverage.find(receipt => receipt.id === 'upper-vented-guard')!.diagnostics.length > 0);
  assert.ok(document.coverage.find(receipt => receipt.id === 'elbow-gearbox-cover')!.diagnostics.length > 0);
  const options = { width: 1400, height: 1100, padding: 50, hiddenLines: false } as const;
  const svg = renderSvg(document, options);
  assert.doesNotMatch(svg, /stroke-dasharray|<text|<foreignObject|<canvas/);
  assert.match(svg, /data-view="camera"/);
  const png = await renderPng(document, options), dimensions = new DataView(png.buffer, png.byteOffset);
  assert.deepEqual([dimensions.getUint32(16), dimensions.getUint32(20)], [1400, 1100]);
  assert.equal(JSON.stringify(fixture.items), before);
});
