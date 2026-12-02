import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CadPartError,
  checkBrep,
  evaluateCadPart,
  exportStep,
  importStep,
  massPropertiesOf,
  tessellateBrep,
} from '../dist/index.js';

const doc = (features) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters: {},
  features,
});

const xz = { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] };
const topEdges = ['l.side0|l.top', 'l.side1|l.top', 'l.side2|l.top', 'l.side3|l.top'];
const botEdges = ['l.bottom|l.side0', 'l.bottom|l.side1', 'l.bottom|l.side2', 'l.bottom|l.side3'];

function circleSketch(id, radius, center = [0, 0], theta0 = 0) {
  if (theta0 === 0) return { id, kind: 'sketch', profile: 'circle', center, radius };
  return {
    id,
    kind: 'sketch',
    profile: 'loop',
    segments: [{
      kind: 'arc',
      start: [center[0] + radius * Math.cos(theta0), center[1] + radius * Math.sin(theta0)],
      center,
      direction: 'ccw',
    }],
  };
}

function watertight(brep) {
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: 16 });
  const pos = mesh.positions;
  const idx = mesh.indices;
  const halfEdges = new Map();
  const key = (i) => `${pos[i * 3]},${pos[i * 3 + 1]},${pos[i * 3 + 2]}`;
  for (let t = 0; t < idx.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const k = `${key(idx[t + e])}>${key(idx[t + ((e + 1) % 3)])}`;
      halfEdges.set(k, (halfEdges.get(k) ?? 0) + 1);
    }
  }
  for (const [k, count] of halfEdges) {
    const [a, b] = k.split('>');
    if (halfEdges.get(`${b}>${a}`) !== count) return false;
  }
  return true;
}

function assertStrictManifoldSolid(brep, label, genus = 0) {
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `${label}: strict check failed: ${chk.issues.join('; ')}`);
  assert.equal(brep.coedges.length, 2 * brep.edges.length, `${label}: coedges !== 2*edges`);
  const edgeUses = new Map();
  for (const c of brep.coedges) edgeUses.set(c.edge, (edgeUses.get(c.edge) ?? 0) + 1);
  for (const e of brep.edges) assert.equal(edgeUses.get(e.id), 2, `${label}: edge ${e.name ?? e.id} uses`);
  const euler = brep.vertices.length - brep.edges.length + brep.faces.length - (brep.loops.length - brep.faces.length);
  assert.equal(euler, 2 * (1 - genus), `${label}: Euler invariant`);
  assert.equal(watertight(brep), true, `${label}: tessellation not watertight`);
}

function evalStrict(label, features, genus = 0) {
  const res = evaluateCadPart(doc(features));
  const out = res.outputs[0];
  assertStrictManifoldSolid(out.brep, label, genus);
  return { out, brep: out.brep, vol: massPropertiesOf(out).volume };
}

function loftBase(r0 = 18, r1 = 10, z0 = 0, z1 = 25, center = [0, 0], theta0 = 0) {
  return [
    circleSketch('s1', r0, center, theta0),
    circleSketch('s2', r1, center, theta0),
    { id: 'l', kind: 'loft', sections: [{ sketch: 's1', z: z0 }, { sketch: 's2', z: z1 }] },
  ];
}

function evalRevolve(r0, r1, z0, z1, rims, radius) {
  const base = [
    { id: 'sk', kind: 'sketch', profile: 'polygon', points: [[0, z0], [r0, z0], [r1, z1], [0, z1]], plane: xz },
    { id: 'r', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' } },
  ];
  const raw = evaluateCadPart(doc(base)).outputs[0].brep;
  const rTop = raw.edges.filter((e) => /side1/.test(e.name) && /side2/.test(e.name)).map((e) => e.name);
  const rBot = raw.edges.filter((e) => /side0/.test(e.name) && /side1/.test(e.name)).map((e) => e.name);
  const edges = rims === 'top' ? rTop : rims === 'bottom' ? rBot : [...rTop, ...rBot];
  return evalStrict(`revolve ${r0}->${r1} ${rims} R${radius}`, [
    ...base,
    { id: 'f', kind: 'fillet', target: 'r', edges, radius },
  ]);
}

test('Loft circle-to-circle conical frustum fillets top, bottom, and both rims cleanly with revolve parity (#1198)', () => {
  const base = loftBase(18, 10, 0, 25);
  for (const radius of [0.5, 1, 2, 4, 6]) {
    for (const [rims, edges] of [
      ['top', topEdges],
      ['bottom', botEdges],
      ['both', [...topEdges, ...botEdges]],
    ]) {
      const lft = evalStrict(`loft ${rims} R${radius}`, [...base, { id: 'f', kind: 'fillet', target: 'l', edges, radius }]);
      const rev = evalRevolve(18, 10, 0, 25, rims, radius);
      const relErr = Math.abs(lft.vol - rev.vol) / rev.vol;
      assert.ok(relErr < 1e-9, `R${radius} ${rims} volume mismatch: relErr=${relErr}`);
    }
  }

  // Single-edge selection propagates smoothly around the tangent quadrant loop.
  const singleTop = evalStrict('single top R2', [...base, { id: 'f', kind: 'fillet', target: 'l', edges: ['l.side0|l.top'], radius: 2 }]);
  const singleBot = evalStrict('single bot R2', [...base, { id: 'f', kind: 'fillet', target: 'l', edges: ['l.bottom|l.side0'], radius: 2 }]);
  const revTop = evalRevolve(18, 10, 0, 25, 'top', 2);
  const revBot = evalRevolve(18, 10, 0, 25, 'bottom', 2);
  assert.ok(Math.abs(singleTop.vol - revTop.vol) / revTop.vol < 1e-9);
  assert.ok(Math.abs(singleBot.vol - revBot.vol) / revBot.vol < 1e-9);

  // Sequential top -> bottom and bottom -> top fillets match simultaneous both-rim fillet.
  const revBoth = evalRevolve(18, 10, 0, 25, 'both', 2);
  const seqTB = evalStrict('seq top->bot R2', [
    ...base,
    { id: 'f1', kind: 'fillet', target: 'l', edges: topEdges, radius: 2 },
    { id: 'f2', kind: 'fillet', target: 'f1', edges: botEdges, radius: 2 },
  ]);
  const seqBT = evalStrict('seq bot->top R2', [
    ...base,
    { id: 'f1', kind: 'fillet', target: 'l', edges: botEdges, radius: 2 },
    { id: 'f2', kind: 'fillet', target: 'f1', edges: topEdges, radius: 2 },
  ]);
  assert.ok(Math.abs(seqTB.vol - revBoth.vol) / revBoth.vol < 1e-9);
  assert.ok(Math.abs(seqBT.vol - revBoth.vol) / revBoth.vol < 1e-9);
});

test('Loft conical frustum rim fillets handle rotated seams, off-center axis, inverted taper, 3-section, and hollow solids', () => {
  const revBoth = evalRevolve(18, 10, 0, 25, 'both', 2);
  for (const theta0 of [0.64577, Math.PI / 4, 2.15]) {
    const rotBase = loftBase(18, 10, 0, 25, [15, -20], theta0);
    const out = evalStrict(`rotated ${theta0.toFixed(2)} both`, [
      ...rotBase,
      { id: 'f', kind: 'fillet', target: 'l', edges: [...topEdges, ...botEdges], radius: 2 },
    ]);
    assert.ok(Math.abs(out.vol - revBoth.vol) / revBoth.vol < 1e-9);
  }

  // Inverted frustum (small bottom R10 -> large top R18)
  const invBase = loftBase(10, 18, 0, 25);
  const invBoth = evalStrict('inverted both R2', [
    ...invBase,
    { id: 'f', kind: 'fillet', target: 'l', edges: [...topEdges, ...botEdges], radius: 2 },
  ]);
  const invRev = evalRevolve(10, 18, 0, 25, 'both', 2);
  assert.ok(Math.abs(invBoth.vol - invRev.vol) / invRev.vol < 1e-9);

  // 3-section collinear conical frustum
  const loft3 = [
    circleSketch('s1', 18),
    circleSketch('s2', 14),
    circleSketch('s3', 10),
    { id: 'l', kind: 'loft', sections: [{ sketch: 's1', z: 0 }, { sketch: 's2', z: 12.5 }, { sketch: 's3', z: 25 }] },
  ];
  const l3Brep = evalStrict('3-sec base', loft3).brep;
  const l3Top = l3Brep.edges.filter((e) => /top/.test(e.name)).map((e) => e.name);
  const l3Bot = l3Brep.edges.filter((e) => /bottom/.test(e.name)).map((e) => e.name);
  const l3Both = evalStrict('3-sec both R2', [...loft3, { id: 'f', kind: 'fillet', target: 'l', edges: [...l3Top, ...l3Bot], radius: 2 }]);
  assert.ok(Math.abs(l3Both.vol - revBoth.vol) / revBoth.vol < 1e-9);

  // Hollow circular frustum (outer & inner concentric rims)
  const hollow = [
    { id: 's1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 18, holes: [[{ kind: 'arc', start: [6, 0], center: [0, 0], direction: 'ccw' }]] },
    { id: 's2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10, holes: [[{ kind: 'arc', start: [4, 0], center: [0, 0], direction: 'ccw' }]] },
    { id: 'l', kind: 'loft', sections: [{ sketch: 's1', z: 0 }, { sketch: 's2', z: 25 }] },
  ];
  const hBrep = evalStrict('hollow base', hollow, 1).brep;
  const hOuterTop = hBrep.edges.filter((e) => /^l\.side\d\|l\.top$/.test(e.name)).map((e) => e.name);
  const hOuterBot = hBrep.edges.filter((e) => /^l\.bottom\|l\.side\d$/.test(e.name)).map((e) => e.name);
  const hInnerTop = hBrep.edges.filter((e) => /hole0\.side\d\|l\.top/.test(e.name)).map((e) => e.name);
  const hInnerBot = hBrep.edges.filter((e) => /hole0\.side\d/.test(e.name) && /bottom/.test(e.name)).map((e) => e.name);
  evalStrict('hollow outer top', [...hollow, { id: 'f', kind: 'fillet', target: 'l', edges: hOuterTop, radius: 1.5 }], 1);
  evalStrict('hollow inner bot', [...hollow, { id: 'f', kind: 'fillet', target: 'l', edges: hInnerBot, radius: 1 }], 1);
  evalStrict('hollow all 4 rims', [
    ...hollow,
    { id: 'f', kind: 'fillet', target: 'l', edges: [...hOuterTop, ...hOuterBot, ...hInnerTop, ...hInnerBot], radius: 1 },
  ], 1);
});

test('Loft conical frustum chamfer, STEP roundtrip, scale invariance (0.1x and 100x), and oversized refusal', () => {
  const base = loftBase(18, 10, 0, 25);
  evalStrict('chamfer top 1', [...base, { id: 'f', kind: 'chamfer', target: 'l', edges: topEdges, distance: 1 }]);

  const both = evalStrict('loft both R2 for step', [...base, { id: 'f', kind: 'fillet', target: 'l', edges: [...topEdges, ...botEdges], radius: 2 }]);
  const stepText = exportStep(both.brep);
  const reimported = importStep(stepText);
  assert.equal(checkBrep(reimported, { strict: true }).valid, true);

  // Scale invariance across 0.1x and 100x (also guards meridian profileCrossings tangency conditioning).
  for (const s of [0.1, 100]) {
    const lft = evalStrict(`scale ${s}x loft both`, [
      ...loftBase(18 * s, 10 * s, 0, 25 * s),
      { id: 'f', kind: 'fillet', target: 'l', edges: [...topEdges, ...botEdges], radius: 2 * s },
    ]);
    const rev = evalRevolve(18 * s, 10 * s, 0, 25 * s, 'both', 2 * s);
    assert.ok(Math.abs(lft.vol - rev.vol) / rev.vol < 1e-9, `scale ${s}x volume mismatch`);
  }

  // Oversized radius reaching axis is refused cleanly.
  for (const r of [15, 20]) {
    const radius = r;
    assert.throws(
      () => evaluateCadPart(doc([...base, { id: 'f', kind: 'fillet', target: 'l', edges: topEdges, radius }])),
      (err) => err instanceof CadPartError && /reaches the axis|RADIUS_EXCEEDS/.test(err.message),
    );
  }
});
