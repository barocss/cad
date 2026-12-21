import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkBrep } from '@barocss/cad';
import { commandById, type Ctx, type Selection } from '../src/app';
import { emptyDoc, withNode, type LoopSegment, type StudioDoc } from '../src/doc';
import { evaluateDoc, partBreps, type BodyResult } from '../src/engine';
import { applyVertexCornerRadius, arcOf, xyPlane } from '../src/sketch';

function buildRoundedRectDoc(clockwise: boolean): StudioDoc {
  const pts: [number, number][] = clockwise
    ? [[0, 0], [0, 21], [40, 21], [40, 0]]
    : [[0, 0], [40, 0], [40, 21], [0, 21]];
  const rounded = applyVertexCornerRadius(
    { kind: 'polygon', closed: true, points: pts, bulges: [0, 0, 0, 0] },
    [0, 1, 2, 3],
    4,
  );
  assert.equal(rounded.ok, true);
  if (!rounded.ok) throw new Error(rounded.reason);

  const segments: LoopSegment[] = rounded.shape.points.map((pt, i) => {
    const next = rounded.shape.points[(i + 1) % rounded.shape.points.length];
    const b = rounded.shape.bulges?.[i] ?? 0;
    if (b === 0) return { kind: 'line', start: pt, end: next };
    const a = arcOf(pt, next, b);
    return { kind: 'arc', start: pt, end: next, center: a.center, direction: b > 0 ? 'ccw' : 'cw' };
  });

  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'loop', segments });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  return doc;
}

function evalBodies(doc: StudioDoc, label: string): BodyResult[] {
  const res = evaluateDoc(doc, 1);
  assert.equal(res.ok, true, `${label}: ${res.ok ? '' : `${res.error.title} — ${res.error.detail}`}`);
  if (!res.ok) throw new Error(res.error.detail);
  return res.bodies;
}

function makeCtx(doc: StudioDoc, bodies: BodyResult[], selection: Selection): Ctx {
  return { doc, bodies, selection, plane: xyPlane };
}

function assertZeroOutOfFootprintFinsOrInvertedTris(body: BodyResult, label: string): void {
  const pos = body.mesh.positions;
  const nrm = body.mesh.normals;
  const idx = body.mesh.indices;

  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    assert.ok(
      x >= -0.02 && x <= 40.02 && y >= -0.02 && y <= 21.02 && z >= -0.02 && z <= 10.02,
      `${label}: out-of-box vertex (${x.toFixed(3)}, ${y.toFixed(3)}, ${z.toFixed(3)})`,
    );
    for (const [cx, cy, sx, sy] of [
      [4, 4, -1, -1],
      [36, 4, 1, -1],
      [36, 17, 1, 1],
      [4, 17, -1, 1],
    ] as const) {
      if ((x - cx) * sx > 0.02 && (y - cy) * sy > 0.02) {
        const dist = Math.hypot(x - cx, y - cy);
        assert.ok(
          dist <= 4.03,
          `${label}: sharp corner fin/flap vertex outside R4 cylinder at (${x.toFixed(3)}, ${y.toFixed(3)}, ${z.toFixed(3)}), r=${dist.toFixed(3)}`,
        );
      }
    }
  }

  for (let t = 0; t < idx.length; t += 3) {
    const i0 = idx[t], i1 = idx[t + 1], i2 = idx[t + 2];
    const p0 = [pos[3 * i0], pos[3 * i0 + 1], pos[3 * i0 + 2]];
    const p1 = [pos[3 * i1], pos[3 * i1 + 1], pos[3 * i1 + 2]];
    const p2 = [pos[3 * i2], pos[3 * i2 + 1], pos[3 * i2 + 2]];
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
    const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    const clen = Math.hypot(cx, cy, cz);
    if (clen < 1e-9) continue;
    const dot = (cx * nrm[3 * i0] + cy * nrm[3 * i0 + 1] + cz * nrm[3 * i0 + 2]) / clen;
    assert.ok(dot > 0.2, `${label}: inverted or fin triangle at tri ${t / 3} (dot=${dot.toFixed(3)})`);
  }
}

describe('Rounded-rectangle extrusion top chamfer fin/flap guard (#4198)', () => {
  it('chamfers top straight, corner-arc, opposite-pair, and full-loop edges on CCW & CW 40x21 R4 extrusions with zero bottom fins/flaps (#4198)', () => {
    const chamfer = commandById('chamfer')!;
    assert.ok(chamfer);

    for (const clockwise of [false, true]) {
      const dirLabel = clockwise ? 'CW' : 'CCW';
      const baseDoc = buildRoundedRectDoc(clockwise);
      const baseBodies = evalBodies(baseDoc, `${dirLabel} 40x21 R4 extrude`);
      const baseVol = baseBodies[0].volume!;
      assert.ok(Math.abs(baseVol - 8262.65) < 0.5, `expected ~8262.65 mm^3, got ${baseVol}`);

      const edges = baseBodies[0].mesh.edges;
      const topEdges = edges
        .map((e, idx) => ({ e, idx }))
        .filter(({ e }) => e.names.some(n => /top/.test(n)));
      const topStraights = topEdges.filter(({ e }) => e.straight).map(({ idx }) => ({ body: 0, edge: idx }));
      const topArcs = topEdges.filter(({ e }) => !e.straight).map(({ idx }) => ({ body: 0, edge: idx }));
      assert.equal(topStraights.length, 4);
      assert.equal(topArcs.length, 4);

      for (const [caseName, picked, distance] of [
        ['single-top-straight-1.5', [topStraights[0]], 1.5],
        ['opposite-top-straights-2.0', [topStraights[0], topStraights[2]], 2.0],
        ['single-top-corner-arc-1.5', [topArcs[0]], 1.5],
        ['full-top-loop-1.5', topEdges.map(({ idx }) => ({ body: 0, edge: idx })), 1.5],
      ] as const) {
        const ctx = makeCtx(baseDoc, baseBodies, { faces: [], edges: [...picked], bodies: [] });
        const chamferedDoc = chamfer.build!(ctx, { ...chamfer.defaults!(ctx), distance });
        const chamferedBodies = evalBodies(chamferedDoc, `${dirLabel} ${caseName}`);
        assert.equal(chamferedBodies.length, 1);
        assert.ok(chamferedBodies[0].volume! < baseVol - 10, `${dirLabel} ${caseName} must remove material`);
        assert.equal(checkBrep(partBreps(chamferedDoc)[0].brep, { strict: true }).valid, true);
        assertZeroOutOfFootprintFinsOrInvertedTris(chamferedBodies[0], `${dirLabel} ${caseName}`);
      }
    }
  });
});
