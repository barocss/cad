import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  checkBrep,
  evaluateCadPart,
  filletEdgesResilient,
  healPostBooleanFilletChains,
} from '../dist/index.js';

test('#4551: filletEdgesResilient expands only geometrically equivalent face-support siblings on #N-disambiguated boolean edges', () => {
  const evalT = (features) =>
    evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features,
    }).outputs.at(-1).brep;

  const plate = evalT([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [-30, -30], max: [30, 30] },
    { id: 'e', kind: 'extrude', sketch: 's', height: 10 },
  ]);
  const boss = evalT([
    {
      id: 's',
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: 12,
      plane: { origin: [0, 0, 5], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    { id: 'e', kind: 'extrude', sketch: 's', height: 25 },
  ]);
  const united = booleanAnalytic(plate, boss, 'union');

  // Select ONLY the z=10 concave boss base circular rim edges
  const baseEdges = united.edges
    .filter((e) => {
      const p0 = united.vertices.find((v) => v.id === e.vertices[0]).point;
      const p1 = united.vertices.find((v) => v.id === e.vertices[1]).point;
      return (
        Math.abs(p0[2] - 10) < 1e-4 &&
        Math.abs(p1[2] - 10) < 1e-4 &&
        Math.abs(Math.hypot(p0[0], p0[1]) - 12) < 0.1
      );
    })
    .map((e) => e.name);

  assert.equal(baseEdges.length, 2, `expected 2 concave base edges, got ${baseEdges.join(', ')}`);

  // Single-half selection must expand ONLY to the matching z=10 concave cylinder-plane sibling,
  // never to z=30 convex boss top edges or y=-30 convex plate outer edges.
  const healSingle = healPostBooleanFilletChains(united, [baseEdges[0]]);
  assert.deepEqual(
    [...healSingle.resolvedEdgeNames].sort(),
    [...baseEdges].sort(),
    `unexpected extra edges expanded: ${healSingle.resolvedEdgeNames.join(', ')}`,
  );
  assert.equal(healSingle.chains.length, 1);
  assert.equal(healSingle.chains[0].convexity, 'concave');

  const res = filletEdgesResilient(united, baseEdges, 3);
  assert.deepEqual([...res.appliedEdgeNames].sort(), [...baseEdges].sort());
  assert.equal(res.check.valid, true);
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.ok(
    res.volumeDeltaMM3 > 100 && res.volumeDeltaMM3 < 220,
    `concave boss base fillet must add material (~+154 mm^3), got ${res.volumeDeltaMM3}`,
  );
});

test('#4284: upright box -> subtract -> vertical multi-edge fillet (with and without shell) remaps #N-renumbered general edges cleanly', async () => {
  const { part } = await import('../dist/api/index.js');

  const p = part('repro')
    .box({ w: 50, d: 40, h: 25 })
    .subtract((t) => t.cylinder({ r: 4, h: 10, x: 0, y: 0, z: 0 }))
    .fillet((b) => b.edges().vertical(), { radius: 2 });
  assert.ok(p.select().faces().names().length >= 14);

  const ps = part('repro_shell')
    .box({ w: 50, d: 40, h: 25 })
    .shell((b) => b.faces().top(), { t: 3 })
    .subtract((t) => t.cylinder({ r: 4, h: 10, x: 0, y: 0, z: 0 }))
    .fillet((b) => b.edges().vertical(), { radius: 2 });
  assert.ok(ps.select().faces().names().length >= 20);

  // Also verify strict B-Rep validity via evaluateCadPart directly
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 40] },
      { id: 'extrude1', kind: 'extrude', sketch: 's1', height: 25 },
      { id: 's2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 4 },
      { id: 'extrude2', kind: 'extrude', sketch: 's2', height: 10 },
      { id: 'sub1', kind: 'difference', target: 'extrude1', tool: 'extrude2' },
      {
        id: 'fillet1',
        kind: 'fillet',
        target: 'sub1',
        edges: [
          'extrude1.side0#2|extrude1.side1',
          'extrude1.side0#2|extrude2.side0',
          'extrude1.side1|extrude1.side2',
          'extrude1.side2|extrude1.side3#2',
          'extrude1.side3#2|extrude2.side0',
          'extrude1.side0#1|extrude1.side3#1',
        ],
        radius: 2,
      },
    ],
  });
  const outBrep = snap.outputs.at(-1).brep;
  const chk = checkBrep(outBrep, { strict: true });
  assert.equal(chk.valid, true, `strict B-Rep failed: ${chk.issues.join('; ')}`);
});
