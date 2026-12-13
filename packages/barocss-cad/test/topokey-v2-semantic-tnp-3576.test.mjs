import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyticOfFace,
  areCoaxialSeamTwins,
  booleanAnalytic,
  captureSemanticEntitySignature,
  evaluateCadPart,
  healBrokenSemanticReference,
  TOPOKEY_V2_HEAL_DEFAULTS,
} from '../dist/index.js';

const D = (features, parameters = {}) => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters, features });

const makeBox = (id, x0, y0, x1, y1, height, extra = {}) => evaluateCadPart(D([
  { id: `${id}_sk`, kind: 'sketch', profile: 'rectangle', min: [x0, y0], max: [x1, y1] },
  { id, kind: 'extrude', sketch: `${id}_sk`, height, ...extra },
])).outputs[0].brep;

const makePoly = (id, points, height) => evaluateCadPart(D([
  { id: `${id}_sk`, kind: 'sketch', profile: 'polygon', points },
  { id, kind: 'extrude', sketch: `${id}_sk`, height },
])).outputs[0].brep;

const makeRoundedRect = (id, x0, y0, x1, y1, r, height) => evaluateCadPart(D([
  {
    id: `${id}_sk`,
    kind: 'sketch',
    profile: 'loop',
    segments: [
      { kind: 'line', start: [x0 + r, y0] },
      { kind: 'arc', start: [x1 - r, y0], center: [x1 - r, y0 + r], direction: 'ccw' },
      { kind: 'line', start: [x1, y0 + r] },
      { kind: 'arc', start: [x1, y1 - r], center: [x1 - r, y1 - r], direction: 'ccw' },
      { kind: 'line', start: [x1 - r, y1] },
      { kind: 'arc', start: [x0 + r, y1], center: [x0 + r, y1 - r], direction: 'ccw' },
      { kind: 'line', start: [x0, y1 - r] },
      { kind: 'arc', start: [x0, y0 + r], center: [x0 + r, y0 + r], direction: 'ccw' },
    ],
  },
  { id, kind: 'extrude', sketch: `${id}_sk`, height },
])).outputs[0].brep;

const makePlateWithHole = (id, w, d, h, cx, cy, r) => {
  const plate = makeBox(`${id}_p`, 0, 0, w, d, h);
  const cyl = evaluateCadPart(D([
    { id: `${id}_hsk`, kind: 'sketch', profile: 'circle', center: [cx, cy], radius: r },
    { id: `${id}_h`, kind: 'extrude', sketch: `${id}_hsk`, height: h + 4, from: -2 },
  ])).outputs[0].brep;
  return booleanAnalytic(plate, cyl, 'difference', { id });
};

function forceRenumber(brep, prefix) {
  return {
    ...brep,
    lineage: undefined,
    faces: brep.faces.map((f, i) => ({ ...f, id: `${prefix}_f_${i}`, name: `${prefix}_face_${i}` })),
    loops: brep.loops.map(l => {
      const idx = brep.faces.findIndex(f => f.id === l.face);
      return { ...l, face: idx >= 0 ? `${prefix}_f_${idx}` : l.face };
    }),
    edges: brep.edges.map((e, i) => ({ ...e, id: `${prefix}_e_${i}`, name: `${prefix}_edge_${i}` })),
    coedges: brep.coedges.map(c => {
      const idx = brep.edges.findIndex(e => e.id === c.edge);
      return { ...c, edge: idx >= 0 ? `${prefix}_e_${idx}` : c.edge };
    }),
  };
}

const findPlane = (brep, nx, ny, nz) => brep.faces.find(f => {
  const a = analyticOfFace(f);
  return a && a.kind === 'plane' && (a.normal[0] * nx + a.normal[1] * ny + a.normal[2] * nz) > 0.95;
});

const findBore = (brep) => brep.faces.find(f => {
  const a = analyticOfFace(f);
  return a && a.kind === 'cylinder' && a.outward === -1;
});

test('#3576: TopoKey v2 calibrated Semantic-TNP achieves 10/10 (100%) survival under forced face renumbering', () => {
  assert.equal(TOPOKEY_V2_HEAL_DEFAULTS.autoAcceptConfidence, 0.72);
  assert.equal(TOPOKEY_V2_HEAL_DEFAULTS.minMargin, 0.04);
  assert.equal(TOPOKEY_V2_HEAL_DEFAULTS.maxTiltDeg, 15);

  const scenarios = [
    {
      name: '1. Uniform resize (20x20x10 -> 40x40x20)',
      before: makeBox('s1a', 0, 0, 20, 20, 10),
      after: makeBox('s1b', 0, 0, 40, 40, 20),
      pick: b => findPlane(b, 1, 0, 0),
      verify: f => analyticOfFace(f)?.kind === 'plane' && analyticOfFace(f).normal[0] > 0.99,
    },
    {
      name: '2. Non-uniform stretch (20x20x10 -> 60x15x25)',
      before: makeBox('s2a', 0, 0, 20, 20, 10),
      after: makeBox('s2b', 0, 0, 60, 15, 25),
      pick: b => findPlane(b, 1, 0, 0),
      verify: f => analyticOfFace(f)?.kind === 'plane' && analyticOfFace(f).normal[0] > 0.99,
    },
    {
      name: '3. Translation shift (+50, +30, 0)',
      before: makeBox('s3a', 0, 0, 20, 20, 10),
      after: makeBox('s3b', 50, 30, 70, 50, 10),
      pick: b => findPlane(b, 0, 0, 1),
      verify: f => analyticOfFace(f)?.kind === 'plane' && analyticOfFace(f).normal[2] > 0.99,
    },
    {
      name: '4. Vertex reorder (cyclic shift)',
      before: makePoly('s4a', [[0, 0], [20, 0], [20, 10], [0, 10]], 8),
      after: makePoly('s4b', [[20, 0], [20, 10], [0, 10], [0, 0]], 8),
      pick: b => findPlane(b, 1, 0, 0),
      verify: f => analyticOfFace(f)?.kind === 'plane' && analyticOfFace(f).normal[0] > 0.99,
    },
    {
      name: '5. L-notch inserted on unrelated wall',
      before: makePoly('s5a', [[0, 0], [20, 0], [20, 20], [0, 20]], 8),
      after: makePoly('s5b', [[0, 0], [20, 0], [20, 20], [10, 20], [10, 14], [0, 14]], 8),
      pick: b => findPlane(b, 1, 0, 0),
      verify: f => analyticOfFace(f)?.kind === 'plane' && analyticOfFace(f).normal[0] > 0.99,
    },
    {
      name: '6. Rounded-rect shape swap (4 -> 8 segments)',
      before: makeBox('s6a', 0, 0, 30, 20, 8),
      after: makeRoundedRect('s6b', 0, 0, 30, 20, 3, 8),
      pick: b => findPlane(b, 1, 0, 0),
      verify: f => analyticOfFace(f)?.kind === 'plane' && analyticOfFace(f).normal[0] > 0.99,
    },
    {
      name: '7. Shifted seam-split cylindrical hole ((12,10) -> (22,12))',
      before: makePlateWithHole('s7a', 40, 20, 8, 12, 10, 4),
      after: makePlateWithHole('s7b', 40, 20, 8, 22, 12, 4),
      pick: b => findBore(b),
      verify: f => analyticOfFace(f)?.kind === 'cylinder' && analyticOfFace(f).outward === -1,
    },
    {
      name: '8. Doubled seam-split cylindrical hole (R=3 -> R=6)',
      before: makePlateWithHole('s8a', 40, 20, 8, 20, 10, 3),
      after: makePlateWithHole('s8b', 40, 20, 8, 20, 10, 6),
      pick: b => findBore(b),
      verify: f => analyticOfFace(f)?.kind === 'cylinder' && analyticOfFace(f).outward === -1 && Math.abs(analyticOfFace(f).radius - 6) < 1e-3,
    },
    {
      name: '9. 5-degree side-wall draft (within 15-degree tilt window)',
      before: makeBox('s9a', 0, 0, 30, 20, 10),
      after: makeBox('s9b', 0, 0, 30, 20, 10, { draft: 5 }),
      pick: b => findPlane(b, 1, 0, 0),
      verify: f => analyticOfFace(f)?.kind === 'plane' && analyticOfFace(f).normal[0] > Math.cos((15 * Math.PI) / 180),
    },
    {
      name: '10. Top face pocket split (through-hole/pocket added to top)',
      before: makeBox('s10a', 0, 0, 30, 20, 10),
      after: makePlateWithHole('s10b', 30, 20, 10, 15, 10, 4),
      pick: b => findPlane(b, 0, 0, 1),
      verify: f => analyticOfFace(f)?.kind === 'plane' && analyticOfFace(f).normal[2] > 0.99,
    },
  ];

  let passed = 0;
  for (const sc of scenarios) {
    const pickedFace = sc.pick(sc.before);
    assert.ok(pickedFace, `${sc.name}: could not pick initial face`);
    const sig = captureSemanticEntitySignature(sc.before, 'face', pickedFace.id);
    assert.ok(sig, `${sc.name}: failed to capture signature`);
    const scrambled = forceRenumber(sc.after, 'renum');
    const receipt = healBrokenSemanticReference(scrambled, sig);
    assert.equal(
      receipt.status,
      'auto-healed',
      `${sc.name}: expected auto-healed, got ${receipt.status} (conf=${receipt.confidence.toFixed(3)}, margin=${receipt.margin.toFixed(3)})`,
    );
    assert.ok(receipt.reboundEntityId, `${sc.name}: expected reboundEntityId`);
    const matched = scrambled.faces.find(f => f.id === receipt.reboundEntityId);
    assert.ok(matched && sc.verify(matched), `${sc.name}: rebound face failed geometric verification`);
    passed++;
  }
  assert.equal(passed, 10, `expected 10/10 TNP survival, got ${passed}/10`);

  // Verify coaxial seam-split twin detection directly on a hole bore
  const holed = makePlateWithHole('twin', 40, 20, 8, 20, 10, 4);
  const bores = holed.faces.filter(f => {
    const a = analyticOfFace(f);
    return a && a.kind === 'cylinder' && a.outward === -1;
  });
  assert.ok(bores.length >= 2, 'expected seam-split hole bore with >= 2 half-cylinder faces');
  const s0 = captureSemanticEntitySignature(holed, 'face', bores[0].id);
  const s1 = captureSemanticEntitySignature(holed, 'face', bores[1].id);
  assert.ok(s0 && s1 && areCoaxialSeamTwins(s0, s1, 10), 'seam-split half-cylinders must be recognized as coaxial twins');
});
