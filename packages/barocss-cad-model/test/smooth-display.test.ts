import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, starterDoc, withNode, type SweepCurvePath } from '../src/engine/doc';
import { evaluateDoc, placeBody } from '../src/engine/evaluate';
import type { DisplayBuffers } from '../src/engine/mesh';
import { MeshReceiver, MeshSender } from '../src/engine/meshWire';

function buildHelixSweepCurvePath(majorR: number, pitch: number, turns: number, segsPerTurn = 6): SweepCurvePath {
  const totalAngle = 2 * Math.PI * turns;
  const nSeg = Math.max(4, Math.ceil(turns * segsPerTurn));
  const dTheta = totalAngle / nSeg;
  const alpha = (4 / 3) * Math.tan(dTheta / 4);
  const totalH = pitch * turns;
  const zStart = -totalH / 2;
  const dz = totalH / nSeg;

  const controlPoints: [number, number, number][] = [[majorR, 0, zStart]];
  const weights: number[] = [1];
  const knots: number[] = [0, 0, 0, 0];

  for (let i = 0; i < nSeg; i++) {
    const t0 = i * dTheta;
    const t1 = (i + 1) * dTheta;
    const z0 = zStart + i * dz;
    const z1 = zStart + (i + 1) * dz;
    const c0 = Math.cos(t0), s0 = Math.sin(t0);
    const c1 = Math.cos(t1), s1 = Math.sin(t1);
    controlPoints.push(
      [majorR * c0 - alpha * majorR * s0, majorR * s0 + alpha * majorR * c0, z0 + dz / 3],
      [majorR * c1 + alpha * majorR * s1, majorR * s1 - alpha * majorR * c1, z1 - dz / 3],
      [majorR * c1, majorR * s1, z1],
    );
    weights.push(1, 1, 1);
    if (i === nSeg - 1) {
      knots.push(1, 1, 1, 1);
    } else {
      const u = (i + 1) / nSeg;
      knots.push(u, u, u);
    }
  }
  return { degree: 3, knots, controlPoints, weights };
}

function packetBytes(detail: DisplayBuffers): number {
  return detail.positions.byteLength
    + detail.normals.byteLength
    + detail.faceOfVertex.byteLength
    + detail.indices.byteLength
    + detail.edgeLines.byteLength
    + detail.edgeOfSegment.byteLength;
}

test('smoothDisplay refines hourglass 3-section Loft and preserves canonical face/edge owners', () => {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 16 });
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 });
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 16 });
  doc = withNode(doc, { kind: 'loft', sections: [{ sketch: 0, z: 0 }, { sketch: 1, z: 20 }, { sketch: 2, z: 40 }] });

  const canonical = evaluateDoc(doc, 1, 8, true);
  const smoothed = evaluateDoc(doc, 2, 8, true, undefined, { smoothDisplay: true });
  assert.ok(canonical.ok && smoothed.ok);
  assert.equal(canonical.bodies[0].mesh.smoothDetail, undefined);

  const mesh = smoothed.bodies[0].mesh;
  assert.ok(mesh.smoothDetail, 'expected smoothDetail on 3-section circular Loft');
  assert.ok(mesh.smoothDetail.edgeLines.length > mesh.edgeLines.length * 2,
    `expected at least 2x denser edge polyline (${mesh.smoothDetail.edgeLines.length} vs ${mesh.edgeLines.length})`);
  assert.ok(mesh.smoothDetail.indices.length > mesh.indices.length * 2,
    `expected denser curved triangles (${mesh.smoothDetail.indices.length} vs ${mesh.indices.length})`);

  const faceIndices = [...new Set(mesh.smoothDetail.faceOfVertex)].sort((a, b) => a - b);
  const edgeIndices = [...new Set(mesh.smoothDetail.edgeOfSegment)].sort((a, b) => a - b);
  assert.deepEqual(faceIndices, mesh.faces.map(f => f.index));
  assert.deepEqual(edgeIndices, mesh.edges.map(e => e.index));

  const stripped = { ...mesh };
  delete stripped.smoothDetail;
  assert.deepEqual(stripped, canonical.bodies[0].mesh);
});

test('smoothDisplay refines Revolve, drafted circle Extrude, Bracket-01, and multi-body documents', () => {
  const revolveDoc = withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'polygon', points: [[4, 0], [16, 0], [8, 20], [16, 40], [4, 40]] }),
    { kind: 'revolve', sketch: 0, axis: 'y', origin: [0, 0], angle: 360 },
  );
  const rev = evaluateDoc(revolveDoc, 1, 8, true, undefined, { smoothDisplay: true });
  assert.ok(rev.ok);
  assert.ok(rev.bodies[0].mesh.smoothDetail, 'expected smoothDetail on hourglass Revolve');
  assert.ok(rev.bodies[0].mesh.smoothDetail.edgeLines.length > rev.bodies[0].mesh.edgeLines.length * 2);

  const bracket = evaluateDoc(starterDoc(), 2, 8, true, undefined, { smoothDisplay: true });
  assert.ok(bracket.ok);
  assert.ok(bracket.bodies[0].mesh.smoothDetail, 'expected smoothDetail on Bracket-01 with holes/fillets');

  let multi = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  multi = withNode(multi, { kind: 'extrude', sketch: 0, height: 10 });
  multi = withNode(multi, { kind: 'sketch', profile: 'circle', center: [50, 0], radius: 12 });
  multi = withNode(multi, { kind: 'extrude', sketch: 2, height: 15, draft: -10 });
  const multiEval = evaluateDoc(multi, 3, 8, true, undefined, { smoothDisplay: true });
  assert.ok(multiEval.ok);
  assert.equal(multiEval.bodies.length, 2);
  assert.equal(multiEval.bodies[0].mesh.smoothDetail, undefined, 'planar box should not allocate smoothDetail');
  assert.ok(multiEval.bodies[1].mesh.smoothDetail, 'tapered circular frustum should allocate smoothDetail');
});

test('smoothDetail strips on placeBody and round-trips through MeshSender/MeshReceiver', () => {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 14 });
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 });
  doc = withNode(doc, { kind: 'loft', sections: [{ sketch: 0, z: 0 }, { sketch: 1, z: 24 }] });

  const evaluated = evaluateDoc(doc, 1, 8, true, undefined, { smoothDisplay: true });
  assert.ok(evaluated.ok);
  assert.ok(evaluated.bodies[0].mesh.smoothDetail);

  const placed = placeBody(evaluated.bodies[0], [1, 0, 0, 0, 1, 0, 0, 0, 1], [10, 0, 0]);
  assert.equal(placed.mesh.smoothDetail, undefined);

  const sender = new MeshSender(), receiver = new MeshReceiver();
  const packed = sender.pack('evaluate', evaluated);
  const decoded = receiver.unpack('evaluate', structuredClone(packed.result, { transfer: packed.transfer }));
  assert.ok(decoded.ok);
  assert.deepEqual(decoded, evaluated);
});

test('smoothDisplay refines 4-turn helical sweep-curve (r=22, pitch=14, turns=4, wire=3.2) and cascades quality tiers under 4 MB budget', () => {
  const buildSpringDoc = (turns: number) => {
    let doc = withNode(emptyDoc(), {
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: 3.2,
      plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    });
    doc = withNode(doc, {
      kind: 'sweep-curve',
      sketch: 0,
      name: `spring_${turns}t`,
      path: buildHelixSweepCurvePath(22, 14, turns, 6),
    });
    return doc;
  };

  // 1. 4-turn coil spring: receives dense smoothDetail (> 15,000 vertices) within 4 MB budget
  const spring4Doc = buildSpringDoc(4);
  const canonical4 = evaluateDoc(spring4Doc, 1, 8, true);
  const smoothed4 = evaluateDoc(spring4Doc, 2, 8, true, undefined, { smoothDisplay: true });
  assert.ok(canonical4.ok && smoothed4.ok);
  assert.equal(canonical4.bodies[0].mesh.smoothDetail, undefined);

  const body4 = smoothed4.bodies[0];
  const detail4 = body4.mesh.smoothDetail;
  assert.ok(detail4, 'expected smoothDetail on 4-turn helical sweep-curve');
  const vertCount4 = detail4.positions.length / 3;
  assert.ok(vertCount4 > 15_000, `expected > 15,000 smooth vertices on 4-turn helix, got ${vertCount4}`);
  assert.ok(packetBytes(detail4) > 1024 * 1024 && packetBytes(detail4) <= 4 * 1024 * 1024,
    `expected 4-turn smoothDetail packet between 1 MB and 4 MB, got ${packetBytes(detail4)} bytes`);
  assert.equal(body4.mesh.edges.filter(e => e.boundary).length, 0, '4-turn helix must be watertight');

  // Exact Pappus/Guldinus closed-form volume: pi * wire^2 * (turns * hypot(2*pi*R, pitch))
  assert.ok(body4.volume !== null, 'expected finite closed solid volume on 4-turn helix');
  const expectedVol4 = Math.PI * 3.2 * 3.2 * (4 * Math.hypot(2 * Math.PI * 22, 14));
  const relErr4 = Math.abs(body4.volume - expectedVol4) / expectedVol4;
  assert.ok(relErr4 < 2e-3, `4-turn helix volume relErr too large: ${relErr4}`);

  // Canonical face & edge owner index preservation + unit normals
  const faceIndices4 = [...new Set(detail4.faceOfVertex)].sort((a, b) => a - b);
  const edgeIndices4 = [...new Set(detail4.edgeOfSegment)].sort((a, b) => a - b);
  assert.deepEqual(faceIndices4, body4.mesh.faces.map(f => f.index));
  assert.deepEqual(edgeIndices4, body4.mesh.edges.map(e => e.index));
  for (let i = 0; i < detail4.normals.length; i += 3) {
    const len = Math.hypot(detail4.normals[i], detail4.normals[i + 1], detail4.normals[i + 2]);
    assert.ok(Math.abs(len - 1) < 1e-3, `expected unit normal at vertex ${i / 3}, got length ${len}`);
  }

  // 2. Multi-turn cascade across SMOOTH_QUALITIES = [24, 16, 12]:
  // turns=10 exceeds 4 MB at q=24 (~6.2 MB) and falls back to q=16 (~2.8 MB);
  // turns=16 exceeds 4 MB at both q=24 and q=16 (~4.4 MB) and falls back to q=12 (~2.5 MB).
  const smoothed10 = evaluateDoc(buildSpringDoc(10), 3, 8, true, undefined, { smoothDisplay: true });
  const smoothed16 = evaluateDoc(buildSpringDoc(16), 4, 8, true, undefined, { smoothDisplay: true });
  assert.ok(smoothed10.ok && smoothed16.ok);
  const detail10 = smoothed10.bodies[0].mesh.smoothDetail;
  const detail16 = smoothed16.bodies[0].mesh.smoothDetail;
  assert.ok(detail10, 'expected q=16 smoothDetail fallback on 10-turn helix');
  assert.ok(detail16, 'expected q=12 smoothDetail fallback on 16-turn helix');
  assert.ok(packetBytes(detail10) <= 4 * 1024 * 1024);
  assert.ok(packetBytes(detail16) <= 4 * 1024 * 1024);
  assert.ok(detail10.indices.length > smoothed10.bodies[0].mesh.indices.length);
  assert.ok(detail16.indices.length > smoothed16.bodies[0].mesh.indices.length);
});
