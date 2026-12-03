import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBrep,
  evaluateCadPart,
  exportStepAssembly,
  faceGeometry,
  importStepAssembly,
  tessellateBrep,
  transformBrep,
} from '../dist/index.js';

function meshBounds(brep) {
  const pos = tessellateBrep(brep).positions;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      if (pos[i + k] < min[k]) min[k] = pos[i + k];
      if (pos[i + k] > max[k]) max[k] = pos[i + k];
    }
  }
  return { min, max };
}

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const ROT_Z_90 = [0, -1, 0, 1, 0, 0, 0, 0, 1];

function buildBoardBrep(holes, originOffset = [0, 0, 0]) {
  const pts = [
    [0, 0],
    [50, 0],
    [50, 32],
    [47, 35],
    [0, 35],
  ];
  const features = [
    { id: 'outline', kind: 'sketch', profile: 'polygon', points: pts },
    { id: 'slab', kind: 'extrude', sketch: 'outline', height: 1.6 },
  ];
  let prev = 'slab';
  for (const h of holes) {
    features.push({
      id: `${h.id}_cut`,
      kind: 'hole',
      target: prev,
      center: h.center,
      radius: h.radius,
    });
    prev = `${h.id}_cut`;
  }
  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features,
  });
  let brep = part.outputs[part.outputs.length - 1].brep;
  if (originOffset[0] !== 0 || originOffset[1] !== 0 || originOffset[2] !== 0) {
    brep = transformBrep(brep, { matrix: IDENTITY, offset: originOffset });
  }
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  return brep;
}

function buildBoxBrep(sx, sy, sz) {
  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-sx / 2, -sy / 2], max: [sx / 2, sy / 2] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: sz },
    ],
  });
  const brep = part.outputs[0].brep;
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  return brep;
}

function extractVerticalHoleCenters(brep) {
  const centers = [];
  for (const f of brep.faces) {
    const g = faceGeometry(f);
    if (!g || g.kind !== 'cylinder' || g.out !== -1) continue;
    if (Math.abs(g.a[2]) < 0.999) continue;
    const [cx, cy] = g.c;
    if (!centers.some(c => Math.hypot(c.cx - cx, c.cy - cy) < 1e-4)) {
      centers.push({ cx, cy, r: g.r });
    }
  }
  return centers.sort((a, b) => a.cx - b.cx || a.cy - b.cy);
}

test('STEP assembly preserves revision A vs B hole move, connector move, height change, and unchanged shared definitions', () => {
  const holesA = [
    { id: 'MH1', center: [4, 4], radius: 1.6 },
    { id: 'MH2', center: [46, 4], radius: 1.6 },
    { id: 'MH3', center: [4, 31], radius: 1.6 },
    { id: 'MH4', center: [43, 28], radius: 1.6 },
  ];
  const holesB = [
    { id: 'MH1', center: [4, 4], radius: 1.6 },
    { id: 'MH2', center: [46, 4], radius: 1.6 },
    { id: 'MH3', center: [4, 31], radius: 1.6 },
    { id: 'MH4', center: [40.5, 27], radius: 1.6 },
  ];

  const keyBrep = buildBoxBrep(4, 2, 3);
  const usbBrep = buildBoxBrep(9, 7.6, 3.2);
  const u1RevA = buildBoxBrep(8, 6, 7.5);
  const u1RevB = buildBoxBrep(8, 6, 11.5);

  const stepA = exportStepAssembly({
    schema: 'AP214',
    rootId: 'BoardAsm',
    definitions: [
      {
        id: 'BoardAsm',
        name: 'RefBoardAsm',
        revision: '1',
        breps: [],
        occurrences: [
          { id: '1', name: 'RefBoard_PCB', definitionId: 'RefBoard_PCB', placement: { matrix: IDENTITY, offset: [0, 0, 0] } },
          { id: '2', name: 'J1', definitionId: 'USB_C', placement: { matrix: IDENTITY, offset: [25, 32, 1.6] } },
          { id: '3', name: 'U1', definitionId: 'Tall_Mod', placement: { matrix: IDENTITY, offset: [22, 16, 1.6] } },
          { id: '4', name: 'K1', definitionId: 'Key_4x2x3', placement: { matrix: IDENTITY, offset: [12, 8, 1.6] } },
          { id: '5', name: 'K2', definitionId: 'Key_4x2x3', placement: { matrix: ROT_Z_90, offset: [39, 24, 1.6] } },
        ],
      },
      { id: 'RefBoard_PCB', name: 'RefBoard_PCB', revision: '1', breps: [buildBoardBrep(holesA)], occurrences: [] },
      { id: 'USB_C', name: 'USB_C', revision: '1', breps: [usbBrep], occurrences: [] },
      { id: 'Tall_Mod', name: 'Tall_Mod', revision: '1', breps: [u1RevA], occurrences: [] },
      { id: 'Key_4x2x3', name: 'Key_4x2x3', revision: '1', breps: [keyBrep], occurrences: [] },
    ],
  }, { timestamp: '2026-12-01T00:00:00' });

  const stepB = exportStepAssembly({
    schema: 'AP214',
    rootId: 'BoardAsm',
    definitions: [
      {
        id: 'BoardAsm',
        name: 'RefBoardAsm',
        revision: '2',
        breps: [],
        occurrences: [
          { id: '1', name: 'RefBoard_PCB', definitionId: 'RefBoard_PCB', placement: { matrix: IDENTITY, offset: [0, 0, 0] } },
          { id: '2', name: 'J1', definitionId: 'USB_C', placement: { matrix: IDENTITY, offset: [28.5, 32, 1.6] } },
          { id: '3', name: 'U1', definitionId: 'Tall_Mod', placement: { matrix: IDENTITY, offset: [22, 16, 1.6] } },
          { id: '4', name: 'K1', definitionId: 'Key_4x2x3', placement: { matrix: IDENTITY, offset: [12, 8, 1.6] } },
          { id: '5', name: 'K2', definitionId: 'Key_4x2x3', placement: { matrix: ROT_Z_90, offset: [39, 24, 1.6] } },
        ],
      },
      { id: 'RefBoard_PCB', name: 'RefBoard_PCB', revision: '2', breps: [buildBoardBrep(holesB)], occurrences: [] },
      { id: 'USB_C', name: 'USB_C', revision: '1', breps: [usbBrep], occurrences: [] },
      { id: 'Tall_Mod', name: 'Tall_Mod', revision: '2', breps: [u1RevB], occurrences: [] },
      { id: 'Key_4x2x3', name: 'Key_4x2x3', revision: '1', breps: [keyBrep], occurrences: [] },
    ],
  }, { timestamp: '2026-12-01T00:00:00' });

  const asmA = importStepAssembly(stepA);
  const asmB = importStepAssembly(stepB);
  const rootA = asmA.definitions.find(d => d.id === asmA.rootId);
  const rootB = asmB.definitions.find(d => d.id === asmB.rootId);
  assert.equal(rootA.revision, '1');
  assert.equal(rootB.revision, '2');

  const boardA = asmA.definitions.find(d => d.id === 'RefBoard_PCB');
  const boardB = asmB.definitions.find(d => d.id === 'RefBoard_PCB');
  const boresA = extractVerticalHoleCenters(boardA.breps[0]);
  const boresB = extractVerticalHoleCenters(boardB.breps[0]);
  assert.equal(boresA.length, 4);
  assert.equal(boresB.length, 4);
  // MH1, MH2, MH3 match; MH4 moved from (43,28) to (40.5,27)
  assert.ok(boresB.some(b => Math.hypot(b.cx - 40.5, b.cy - 27) < 1e-6));
  assert.ok(!boresB.some(b => Math.hypot(b.cx - 43, b.cy - 28) < 1e-6));

  // Connector J1 shifted +3.5 mm X
  const j1A = rootA.occurrences.find(o => o.name === 'J1');
  const j1B = rootB.occurrences.find(o => o.name === 'J1');
  assert.deepEqual(j1A.placement.offset, [25, 32, 1.6]);
  assert.deepEqual(j1B.placement.offset, [28.5, 32, 1.6]);

  // U1 height grew 7.5 -> 11.5 mm while K1/K2 stayed unchanged
  const u1DefA = asmA.definitions.find(d => d.id === 'Tall_Mod');
  const u1DefB = asmB.definitions.find(d => d.id === 'Tall_Mod');
  const u1BoxA = meshBounds(u1DefA.breps[0]);
  const u1BoxB = meshBounds(u1DefB.breps[0]);
  assert.ok(Math.abs((u1BoxA.max[2] - u1BoxA.min[2]) - 7.5) < 1e-6);
  assert.ok(Math.abs((u1BoxB.max[2] - u1BoxB.min[2]) - 11.5) < 1e-6);

  const k1A = rootA.occurrences.find(o => o.name === 'K1');
  const k1B = rootB.occurrences.find(o => o.name === 'K1');
  const k2A = rootA.occurrences.find(o => o.name === 'K2');
  const k2B = rootB.occurrences.find(o => o.name === 'K2');
  assert.deepEqual(k1A.placement, k1B.placement);
  assert.deepEqual(k2A.placement, k2B.placement);
});

test('STEP assembly preserves duplicate names, XCAF internal labels, and shifted origin without silent heuristics', () => {
  const boardShifted = buildBoardBrep(
    [{ id: 'MH1', center: [4, 4], radius: 1.6 }],
    [-25, -17.5, 0],
  );
  const compBrep = buildBoxBrep(4, 2, 2);

  const stepAmbiguous = exportStepAssembly({
    schema: 'AP214',
    rootId: 'AmbiguousAsm',
    definitions: [
      {
        id: 'AmbiguousAsm',
        name: 'AmbiguousAsm',
        revision: '2',
        breps: [],
        occurrences: [
          { id: '1', name: 'RefBoard_PCB', definitionId: 'RefBoard_PCB', placement: { matrix: IDENTITY, offset: [0, 0, 0] } },
          { id: '2', name: 'J1', definitionId: 'Comp_Box', placement: { matrix: IDENTITY, offset: [0, 14, 1.6] } },
          { id: '3', name: 'J1', definitionId: 'Comp_Box', placement: { matrix: IDENTITY, offset: [10, 14, 1.6] } },
          { id: '4', name: '=>[0:1:1:9]', definitionId: '=>[0:1:1:9]', placement: { matrix: IDENTITY, offset: [-10, 4, 1.6] } },
        ],
      },
      { id: 'RefBoard_PCB', name: 'RefBoard_PCB', revision: '2', breps: [boardShifted], occurrences: [] },
      { id: 'Comp_Box', name: 'Comp_Box', revision: '1', breps: [compBrep], occurrences: [] },
      { id: '=>[0:1:1:9]', name: '=>[0:1:1:9]', revision: '1', breps: [compBrep], occurrences: [] },
    ],
  }, { timestamp: '2026-12-01T00:00:00' });

  const imported = importStepAssembly(stepAmbiguous);
  const root = imported.definitions.find(d => d.id === imported.rootId);
  assert.equal(root.occurrences.filter(o => o.name === 'J1').length, 2, 'duplicate J1 occurrences preserved');
  assert.ok(root.occurrences.some(o => o.name === '=>[0:1:1:9]'), 'unresolved XCAF label preserved');

  const board = imported.definitions.find(d => d.id === 'RefBoard_PCB');
  const bounds = meshBounds(board.breps[0]);
  assert.ok(Math.abs(bounds.min[0] - (-25)) < 1e-6);
  assert.ok(Math.abs(bounds.min[1] - (-17.5)) < 1e-6);
});
