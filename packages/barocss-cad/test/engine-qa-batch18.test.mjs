import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as cad from '../dist/index.js';

describe('Engine QA Batch #18 (#4453, #4445, #4446, #4436)', () => {
  it('#4453: exportStepAssembly aggregates validation properties in O(|V|+|E|) without exponential DAG hang', () => {
    const part = cad.evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 's1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5 },
        { id: 'e1', kind: 'extrude', sketch: 's1', height: 10 },
      ],
    });
    const DEPTH = 22;
    const defs = [{ id: 'd0', name: 'Leaf', breps: [part.outputs[0].brep], occurrences: [] }];
    for (let i = 1; i <= DEPTH; i++) {
      defs.push({
        id: `d${i}`,
        name: `Node_${i}`,
        breps: [],
        occurrences: [
          { id: `o_${i}_a`, name: 'a', definitionId: `d${i - 1}`, placement: cad.STEP_IDENTITY_PLACEMENT },
          { id: `o_${i}_b`, name: 'b', definitionId: `d${i - 1}`, placement: { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0.1, 0, 0] } },
        ],
      });
    }
    const asm = { rootId: `d${DEPTH}`, definitions: defs };
    const stepNoVp = cad.exportStepAssembly(asm, { validationProperties: false });
    const parsed = cad.importStepAssembly(stepNoVp);

    const t0 = performance.now();
    const stepWithVp = cad.exportStepAssembly(parsed);
    const elapsedMs = performance.now() - t0;

    assert.ok(elapsedMs < 1500, `expected O(|V|+|E|) export < 1500ms, got ${elapsedMs.toFixed(1)}ms`);
    assert.ok(stepWithVp.includes('ISO-10303-21;'));
    assert.ok(stepWithVp.includes('volume'));
  });
  it('#4445: solveGcs3D escapes z=0 plane for 3D tetrahedron initialized at origin and coplanar z=0', () => {
    const constraints = [
      { id: 'd01', kind: 'distance3d', pointA: 'p0', pointB: 'p1', value: 12 },
      { id: 'd02', kind: 'distance3d', pointA: 'p0', pointB: 'p2', value: 15 },
      { id: 'd12', kind: 'distance3d', pointA: 'p1', pointB: 'p2', value: 18 },
      { id: 'd03', kind: 'distance3d', pointA: 'p0', pointB: 'p3', value: 10 },
      { id: 'd13', kind: 'distance3d', pointA: 'p1', pointB: 'p3', value: 14 },
      { id: 'd23', kind: 'distance3d', pointA: 'p2', pointB: 'p3', value: 16 },
    ];

    // Case 1: all 4 vertices initialized coincident at (0, 0, 0)
    const rZero = cad.solveGcs3D({
      points: [
        { id: 'p0', x: 0, y: 0, z: 0, fixed: true },
        { id: 'p1', x: 0, y: 0, z: 0 },
        { id: 'p2', x: 0, y: 0, z: 0 },
        { id: 'p3', x: 0, y: 0, z: 0 },
      ],
      constraints,
    });
    assert.equal(rZero.converged, true, `expected converged=true, got ${JSON.stringify({ status: rZero.status, maxResidual: rZero.maxResidual })}`);
    assert.ok(rZero.maxResidual < 1e-8, `maxResidual=${rZero.maxResidual}`);
    const ptsZero = new Map(rZero.points.map(p => [p.id, p]));
    for (const c of constraints) {
      const a = ptsZero.get(c.pointA);
      const b = ptsZero.get(c.pointB);
      const d = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
      assert.ok(Math.abs(d - c.value) < 1e-7, `${c.id}: expected ${c.value}, got ${d}`);
    }

    // Case 2: non-coincident coplanar z=0 initialization
    const rCoplanar = cad.solveGcs3D({
      points: [
        { id: 'p0', x: 0, y: 0, z: 0, fixed: true },
        { id: 'p1', x: 12, y: 0, z: 0 },
        { id: 'p2', x: 6, y: 10, z: 0 },
        { id: 'p3', x: 4, y: 4, z: 0 },
      ],
      constraints,
    });
    assert.equal(rCoplanar.converged, true, `coplanar converged=${rCoplanar.converged}, maxR=${rCoplanar.maxResidual}`);
    assert.ok(rCoplanar.maxResidual < 1e-8, `coplanar maxResidual=${rCoplanar.maxResidual}`);
  });

  it('#4446: solveGcs2D converges for 3 mutually externally tangent circles initialized at (0, 0) and collinearly', () => {
    const baseSketch = {
      lines: [],
      circles: [
        { id: 'c1', centerPointId: 'c1p', radius: 10, fixedRadius: true },
        { id: 'c2', centerPointId: 'c2p', radius: 6, fixedRadius: true },
        { id: 'c3', centerPointId: 'c3p', radius: 4, fixedRadius: true },
      ],
      constraints: [
        { id: 't12', kind: 'tangent-circle-circle', circleA: 'c1', circleB: 'c2', mode: 'external' },
        { id: 't13', kind: 'tangent-circle-circle', circleA: 'c1', circleB: 'c3', mode: 'external' },
        { id: 't23', kind: 'tangent-circle-circle', circleA: 'c2', circleB: 'c3', mode: 'external' },
      ],
    };

    for (const [label, points] of [
      ['coincident-origin', [
        { id: 'c1p', x: 0, y: 0, fixed: true },
        { id: 'c2p', x: 0, y: 0 },
        { id: 'c3p', x: 0, y: 0 },
      ]],
      ['collinear-x-axis', [
        { id: 'c1p', x: 0, y: 0, fixed: true },
        { id: 'c2p', x: 5, y: 0 },
        { id: 'c3p', x: 10, y: 0 },
      ]],
    ]) {
      const res = cad.solveGcs2D({ ...baseSketch, points });
      assert.equal(res.converged, true, `${label}: expected converged=true, got ${res.status} (maxResidual=${res.maxResidual})`);
      assert.ok(res.maxResidual < 1e-8, `${label}: maxResidual=${res.maxResidual}`);
      const p = new Map(res.points.map(pt => [pt.id, pt]));
      const d12 = Math.hypot(p.get('c2p').x - p.get('c1p').x, p.get('c2p').y - p.get('c1p').y);
      const d13 = Math.hypot(p.get('c3p').x - p.get('c1p').x, p.get('c3p').y - p.get('c1p').y);
      const d23 = Math.hypot(p.get('c3p').x - p.get('c2p').x, p.get('c3p').y - p.get('c2p').y);
      assert.ok(Math.abs(d12 - 16) < 1e-7, `${label} d12=${d12}`);
      assert.ok(Math.abs(d13 - 14) < 1e-7, `${label} d13=${d13}`);
      assert.ok(Math.abs(d23 - 10) < 1e-7, `${label} d23=${d23}`);
    }
  });

  it('#4436: loftSurfaceSheet closed periodic loft produces outward normals and positive mass volume', () => {
    let cid = 0;
    const L = (a, b) => cad.lineCurve(`l_${++cid}`, a, b);
    const sec = (deg) => {
      const a = (deg * Math.PI) / 180;
      const R = 30;
      const r = 8;
      const c = Math.cos(a);
      const s = Math.sin(a);
      const p = [
        [(R - r) * c, (R - r) * s, -r],
        [(R + r) * c, (R + r) * s, -r],
        [(R + r) * c, (R + r) * s, r],
        [(R - r) * c, (R - r) * s, r],
      ];
      return [L(p[0], p[1]), L(p[1], p[2]), L(p[2], p[3]), L(p[3], p[0])];
    };

    const l3 = cad.loftSurfaceSheet({
      id: 'l3',
      sections: [sec(0), sec(120), sec(240)],
      smooth: true,
      closed: true,
    });
    assert.equal(cad.checkBrep(l3.brep, { strict: true }).valid, true);
    const m3 = cad.brepMassProperties(l3.brep, 1);
    assert.ok(m3.volume > 20_000 && m3.volume < 35_000, `3-section periodic loft volume=${m3.volume}`);

    const l4 = cad.loftSurfaceSheet({
      id: 'l4',
      sections: [sec(0), sec(90), sec(180), sec(270)],
      smooth: true,
      closed: true,
      preserveAlignment: true,
    });
    assert.equal(cad.checkBrep(l4.brep, { strict: true }).valid, true);
    const m4 = cad.brepMassProperties(l4.brep, 1);
    assert.ok(m4.volume > 35_000 && m4.volume < 55_000, `4-section periodic loft volume=${m4.volume}`);
  });
});
