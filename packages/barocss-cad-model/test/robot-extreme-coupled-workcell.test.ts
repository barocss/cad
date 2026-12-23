import test from 'node:test';
import assert from 'node:assert/strict';
import { blindDrillPointHeight, checkBrep } from '@barocss/cad';
import { assembly, Location, part, type StudioPart } from '../src/api';
import { mjcfOf, sdfOf, treeOf, urdfOf, usdOf, viewOf } from '../src/api/robotCore';
import { commandById, type Ctx } from '../src/app/commands';
import { solveDoc } from '../src/assembly/edit';
import {
  bodyDocOf,
  instanceJointsOf,
  setInstanceJoints,
  setInstanceRigidity,
} from '../src/assembly/flexible';
import type { Mate } from '../src/assembly/mates';
import { addInstanceMirror } from '../src/assembly/patterns';
import { featureId } from '../src/doc/ids';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import {
  emptyDoc,
  rectanglePart,
  withNode,
  type BodyRef,
  type PartInstance,
  type StudioDoc,
} from '../src/engine/doc';
import { evaluateDoc, evaluatePart, partBreps } from '../src/engine/evaluate';
import { flattenAssembly } from '../src/engine/flatten';
import {
  applyTo,
  coordinates,
  forwardKinematics,
  framePoses,
  frameTarget,
  gravityTorques,
  IK_ANGLE_TOL_RAD,
  IK_POSITION_TOL_M,
  linkBodies,
  linkMasses,
  massMatrix,
  moveMotion,
  moveState,
  pathTo,
  rnea,
  solveIk,
  STANDARD_GRAVITY,
  unknownsOf,
  workspaceMap,
} from '../src/robot';
import { closeLoop, closureOfDoc } from '../src/robot/loop';
import { connectViolations, readMjcf } from '../src/robot/mjcfCheck';
import { modelFk, readSdf, readUsda } from '../src/robot/modelCheck';
import { checkDesign } from '../src/robot/native/harness';
import { readUrdf, urdfFk } from '../src/robot/urdfCheck';
import type { V3 } from '../src/robot/inertia';
import { bomView, checkAssembly, checkBom, declaredContact, deriveBom } from '../src/team/assembly';

const holeCmd = commandById('hole')!;
const linCmd = commandById('linear-pattern')!;
const circCmd = commandById('circular-pattern')!;
const mirCmd = commandById('mirror')!;
const splitCmd = commandById('split')!;
const solid = (node: number): BodyRef => ({ node, side: 'solid' });

function bodyCtx(doc: StudioDoc, bodyIndex = 0): Ctx {
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok, ev.ok ? '' : `${ev.error.title}: ${ev.error.detail}`);
  return { doc, bodies: ev.bodies, selection: { bodies: [bodyIndex], faces: [], edges: [] } };
}

function certifiedPart(name: string, doc: StudioDoc, material: string, color: string): StudioPart {
  const mp = part(name, doc).material(material);
  const md = mp.doc;
  const keys = Object.keys(md.bodies ?? {});
  const styled: StudioDoc = keys.length
    ? { ...md, bodies: { ...md.bodies, [keys[0]]: { ...(md.bodies?.[keys[0]] ?? {}), color } } }
    : md;
  const breps = partBreps(styled);
  assert.equal(breps.length, 1, `${name}: expected single solid B-Rep`);
  const check = checkBrep(breps[0].brep, { strict: true });
  assert.equal(check.valid, true, `${name} failed strict checkBrep: ${check.issues.join('; ')}`);
  return part(name, styled);
}

/** Freudenstein closed-form rocker angle for planar 4-bar verification. */
function freudenstein(a: number, b: number, c: number, d: number, t2: number, branch: 1 | -1): number | null {
  const K1 = d / a;
  const K2 = d / c;
  const K3 = (a * a - b * b + c * c + d * d) / (2 * a * c);
  const P = K1 - Math.cos(t2);
  const Q = -Math.sin(t2);
  const R = K3 - K2 * Math.cos(t2);
  const h = Math.hypot(P, Q);
  if (Math.abs(R) > h) return null;
  return Math.atan2(Q, P) + branch * Math.acos(-R / h);
}

test('extreme workcell parts exercise tilted blind-drill holes, associative mirror, 3D-axis circular pattern, and oblique vector linear pattern under strict checkBrep', () => {
  const rawPod = rectanglePart(36, 28, 26);
  const podSplit = splitCmd.build!(bodyCtx(rawPod), { axis: 'n', nx: 1, ny: 0, nz: 1, at: 42, outputSide: 'negative' });
  const podSplitEv = evaluateDoc(podSplit, 1);
  assert.ok(podSplitEv.ok);
  const volBeforeDrill = podSplitEv.bodies[0].volume!;
  const tiltedIdx = podSplitEv.bodies[0].mesh.faces.findIndex(
    f => f.kind === 'plane' && Math.abs(f.normal[0]) > 0.5 && Math.abs(f.normal[2]) > 0.5,
  );
  assert.ok(tiltedIdx >= 0, 'expected 45-deg tilted face on sensor pod');
  const hCtx: Ctx = {
    doc: podSplit,
    bodies: podSplitEv.bodies,
    selection: { bodies: [], edges: [], faces: [{ body: 0, face: tiltedIdx }] },
  };
  const drilledPodDoc = holeCmd.build!(hCtx, {
    ...holeCmd.defaults!(hCtx),
    type: 'blind-drill',
    d: 6,
    drillDepth: 5,
    pointAngle: 118,
  });
  const drilledEv = evaluateDoc(drilledPodDoc, 1);
  assert.ok(drilledEv.ok);
  const expectedRemoved = Math.PI * 3 * 3 * (5 + blindDrillPointHeight(3, 118) / 3);
  assert.ok(Math.abs(volBeforeDrill - drilledEv.bodies[0].volume! - expectedRemoved) < 0.25);
  certifiedPart('tilted_sensor_pod', drilledPodDoc, 'al6061', '#88c0d0');

  const halfClevis = rectanglePart(22, 34, 18);
  const cCtx = bodyCtx(halfClevis);
  const rightFaceIdx = cCtx.bodies[0].mesh.faces.findIndex(
    f => f.nativeAxisPlane?.axis === 'x' && f.nativeAxisPlane.at === 22,
  );
  assert.ok(rightFaceIdx >= 0);
  const picked = mirCmd.onPick!(cCtx, mirCmd.defaults!(cCtx), {
    face: { body: 0, face: rightFaceIdx },
    edge: null,
    body: 0,
  });
  assert.ok(!('error' in picked));
  const mirroredClevisDoc = mirCmd.build!(cCtx, { ...picked, planeMode: 'associative', result: 'combined' });
  certifiedPart('associative_clevis', mirroredClevisDoc, 'al6061', '#5e81ac');
  const sk0 = mirroredClevisDoc.nodes[0];
  assert.ok(sk0.kind === 'sketch' && sk0.profile === 'rectangle');
  const widenedClevisDoc: StudioDoc = {
    ...mirroredClevisDoc,
    nodes: [{ ...sk0, max: [30, 34] }, ...mirroredClevisDoc.nodes.slice(1)],
  };
  const widenedEv = evaluateDoc(widenedClevisDoc, 1);
  assert.ok(widenedEv.ok && Math.abs(widenedEv.bodies[0].mesh.bounds.max[0] - 60) < 1e-3);

  const lugSeed = withNode(rectanglePart(8, 8, 6), {
    kind: 'translate',
    parent: solid(1),
    offset: [0, 16, 0],
  });
  const circ3dDoc = circCmd.build!(bodyCtx(lugSeed), {
    axis: 'n',
    ax: 1,
    ay: 0,
    az: 1,
    count: 4,
    span: 360,
    px: 0,
    py: 0,
    pz: 0,
    result: 'separate',
  });
  const circ3dEv = evaluateDoc(circ3dDoc, 1);
  assert.ok(circ3dEv.ok && circ3dEv.bodies.length === 4);
  for (const b of partBreps(circ3dDoc)) assert.equal(checkBrep(b.brep, { strict: true }).valid, true);

  const finBlock = rectanglePart(20, 14, 10);
  const obliqueSpanDoc = linCmd.build!(bodyCtx(finBlock), {
    ...linCmd.defaults!(bodyCtx(finBlock)),
    axis: 'n',
    dx: 3,
    dy: 0,
    dz: 1,
    distanceMode: 'span',
    span: 24,
    count: 3,
    result: 'one',
  });
  certifiedPart('oblique_vector_manifold', obliqueSpanDoc, 'ti64', '#b48ead');
});

test('workcell closed-loop 4-bar clamp closes to 1e-9 rad against Freudenstein and exports MJCF, SDF, and USD loop closures', () => {
  const dims = { a: 20, b: 70, c: 50, d: 60, crank0: Math.PI / 3 };
  const A = [20, 20];
  const D = [20 + dims.d, 20];

  const makeLinkBar = (name: string, L: number) => {
    let d = emptyDoc();
    d = withNode(d, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [L + 10, 10] });
    d = withNode(d, { kind: 'extrude', sketch: 0, height: 6 });
    d = withNode(d, { kind: 'hole', parent: solid(1), center: [5, 5], radius: 2.5 });
    d = withNode(d, { kind: 'hole', parent: solid(2), center: [L + 5, 5], radius: 2.5 });
    return {
      part: certifiedPart(name, d, 'steel', '#4c566a'),
      bottom: `${featureId(d.nodes, 1)}.bottom`,
      top: `${featureId(d.nodes, 1)}.top`,
      pinA: `${featureId(d.nodes, 2)}.side0`,
      pinB: `${featureId(d.nodes, 3)}.side0`,
    };
  };

  let baseDoc = emptyDoc();
  baseDoc = withNode(baseDoc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [110, 50] });
  baseDoc = withNode(baseDoc, { kind: 'extrude', sketch: 0, height: 12 });
  baseDoc = withNode(baseDoc, { kind: 'hole', parent: solid(1), center: [A[0], A[1]], radius: 2.5 });
  baseDoc = withNode(baseDoc, { kind: 'hole', parent: solid(2), center: [D[0], D[1]], radius: 2.5 });
  const clampBase = certifiedPart('clamp_base', baseDoc, 'grey-iron', '#3b4252');
  const baseTop = `${featureId(baseDoc.nodes, 1)}.top`;
  const basePinA = `${featureId(baseDoc.nodes, 2)}.side0`;
  const basePinD = `${featureId(baseDoc.nodes, 3)}.side0`;

  const crankBar = makeLinkBar('crank', dims.a);
  const couplerBar = makeLinkBar('coupler', dims.b);
  const rockerBar = makeLinkBar('rocker', dims.c);

  const t4 = freudenstein(dims.a, dims.b, dims.c, dims.d, dims.crank0, 1)!;
  const B = [A[0] + dims.a * Math.cos(dims.crank0), A[1] + dims.a * Math.sin(dims.crank0)];
  const C = [D[0] + dims.c * Math.cos(t4), D[1] + dims.c * Math.sin(t4)];
  const placeBar = (id: string, pDoc: StudioDoc, pivot: number[], th: number, z: number): PartInstance => {
    const cs = Math.cos(th);
    const sn = Math.sin(th);
    return {
      id,
      name: id,
      doc: pDoc,
      position: [pivot[0] - (cs * 5 - sn * 5), pivot[1] - (sn * 5 + cs * 5), z],
      rotation: [0, 0, (th * 180) / Math.PI],
    };
  };

  const mates: Mate[] = [
    { id: 'Ac', kind: 'concentric', a: { part: 'base', face: basePinA }, b: { part: 'crank', face: crankBar.pinA } },
    { id: 'Af', kind: 'coincident', a: { part: 'base', face: baseTop }, b: { part: 'crank', face: crankBar.bottom } },
    { id: 'Bc', kind: 'concentric', a: { part: 'crank', face: crankBar.pinB }, b: { part: 'coupler', face: couplerBar.pinA } },
    { id: 'Bf', kind: 'coincident', a: { part: 'crank', face: crankBar.top }, b: { part: 'coupler', face: couplerBar.bottom } },
    { id: 'Dc', kind: 'concentric', a: { part: 'base', face: basePinD }, b: { part: 'rocker', face: rockerBar.pinA } },
    { id: 'Df', kind: 'coincident', a: { part: 'base', face: baseTop }, b: { part: 'rocker', face: rockerBar.bottom } },
    { id: 'Cc', kind: 'concentric', a: { part: 'coupler', face: couplerBar.pinB }, b: { part: 'rocker', face: rockerBar.pinB } },
  ];

  const loopDoc: StudioDoc = {
    ...clampBase.doc,
    instances: [
      placeBar('crank', crankBar.part.doc, A, dims.crank0, 12),
      placeBar('coupler', couplerBar.part.doc, B, Math.atan2(C[1] - B[1], C[0] - B[0]), 18),
      placeBar('rocker', rockerBar.part.doc, D, t4, 12),
    ],
    mates,
  };

  const tree = treeOf(loopDoc);
  assert.deepEqual(tree.problems, []);
  assert.equal(tree.loops.length, 1);
  const closure = closureOfDoc(loopDoc, tree, tree.loops[0]);

  const mjcfOut = mjcfOf(loopDoc, 'four_bar_clamp');
  const sdfOut = sdfOf(loopDoc, 'four_bar_clamp');
  const usdOut = usdOf(loopDoc, 'four_bar_clamp');
  assert.deepEqual(mjcfOut.check, []);
  assert.equal(sdfOut.ok, true);
  assert.equal(usdOut.ok, true);
  if (!sdfOut.ok || !usdOut.ok) return;

  const mjcfParsed = readMjcf(mjcfOut.mjcf, new Set(mjcfOut.files.map(f => f.path)));
  assert.equal(mjcfParsed.model.connects.length, 1);
  assert.equal(readSdf(sdfOut.sdf).closures.length, 1);
  assert.equal(readUsda(usdOut.usda).closures.length, 1);

  const sgn = tree.joints[0].axis[2] > 0 ? 1 : -1;
  let q: Record<string, number> = {};
  let worstRad = 0;
  let worstMm = 0;
  for (let degStep = 15; degStep <= 360; degStep += 15) {
    const dq = sgn * ((degStep * Math.PI) / 180);
    const closed = closeLoop(tree, closure, 'base~crank', dq, q);
    q = closed.q;
    const fk = forwardKinematics(tree, q);
    const mRocker = fk.motions.get('rocker')!;
    const pPin = applyTo(mRocker, closure.point);
    const gotAngle = Math.atan2(pPin[1] - D[1], pPin[0] - D[0]);
    const wantAngle = freudenstein(dims.a, dims.b, dims.c, dims.d, dims.crank0 + (degStep * Math.PI) / 180, 1)!;
    const dAng = Math.atan2(Math.sin(gotAngle - wantAngle), Math.cos(gotAngle - wantAngle));
    worstRad = Math.max(worstRad, Math.abs(dAng));

    const pCoupler = applyTo(fk.motions.get(closure.a)!, closure.point);
    const pOther = applyTo(fk.motions.get(closure.b)!, closure.point);
    worstMm = Math.max(
      worstMm,
      Math.hypot(pCoupler[0] - pOther[0], pCoupler[1] - pOther[1], pCoupler[2] - pOther[2]),
    );

    const qExport = Object.fromEntries(Object.entries(q).map(([k, v]) => [sdfOut.names.joints[k], v]));
    assert.ok(connectViolations(mjcfParsed.model, qExport)[0].m <= 1e-9);
  }
  assert.ok(worstRad <= 1e-9, `4-bar Freudenstein error ${worstRad} rad`);
  assert.ok(worstMm <= 1e-9, `4-bar pin closure error ${worstMm} mm`);
});

test('22-occurrence multi-mechanism industrial workcell passes end-to-end B-Rep, assembly, drawing, export, IK, dynamics, checkAssembly, and checkBom verification', async () => {
  const evalPart = async (d: StudioDoc) => evaluatePart(d, 1);

  let bedDoc = emptyDoc();
  bedDoc = withNode(bedDoc, { kind: 'sketch', profile: 'rectangle', min: [-120, -130], max: [260, 130] });
  bedDoc = withNode(bedDoc, { kind: 'extrude', sketch: 0, height: 24 });
  const bedTopFace = `${featureId(bedDoc.nodes, 1)}.top`;
  const bedSideYMin = `${featureId(bedDoc.nodes, 1)}.side0`;
  const bedSideXMin = `${featureId(bedDoc.nodes, 1)}.side3`;
  bedDoc = withNode(bedDoc, { kind: 'hole', parent: solid(1), center: [42, 0], radius: 2.8, depth: 16 });
  const flangeBoltHole = `${featureId(bedDoc.nodes, 2)}.side0`;
  bedDoc = withNode(bedDoc, {
    kind: 'circular-feature-pattern',
    parent: solid(2),
    axis: 'z',
    pivot: [0, 0, 0],
    count: 6,
    span: 360,
    full: true,
  });
  bedDoc = withNode(bedDoc, { kind: 'sketch', profile: 'rectangle', min: [90, -118], max: [104, -106] });
  bedDoc = withNode(bedDoc, { kind: 'extrude', sketch: 4, from: 24, height: 6 });
  bedDoc = withNode(bedDoc, { kind: 'union', left: solid(3), right: solid(5) });
  bedDoc = withNode(bedDoc, { kind: 'linear-feature-pattern', parent: solid(6), axis: 'x', spacing: 42, count: 3 });
  // Running-fit clearance on Z column (r=13.5 vs d=28 bore)
  bedDoc = withNode(bedDoc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 13.5 });
  bedDoc = withNode(bedDoc, { kind: 'extrude', sketch: 8, from: 24, height: 150 });
  const screwColFace = `${featureId(bedDoc.nodes, 9)}.side0`;
  bedDoc = withNode(bedDoc, { kind: 'union', left: solid(7), right: solid(9) });
  const baseDeck = certifiedPart('workcell_deck', bedDoc, 'grey-iron', '#3b4252');

  // Elevator Carriage (al6061): screw bore d=28 + 3 gear bores spaced with clear tip clearance (x = 36, 72, 116)
  const liftPart = certifiedPart(
    'elevator_carriage',
    part('elevator_carriage')
      .box({ w: 160, d: 64, h: 24, x: -28, y: -32, z: 0 })
      .hole(b => b.faces().facing('+z').largest(), { d: 28, x: 0, y: 0 })
      .hole(b => b.faces().facing('+y').largest(), { d: 10, x: 36, y: 12, type: 'blind', depth: 16 })
      .hole(b => b.faces().facing('+y').largest(), { d: 10, x: 72, y: 12, type: 'blind', depth: 16 })
      .hole(b => b.faces().facing('+y').largest(), { d: 10, x: 116, y: 12, type: 'blind', depth: 16 }).doc,
    'al6061',
    '#5e81ac',
  );

  // Running-fit pins (r=4.6 in d=10 bores, h=14 in depth=16 blind bores) so tessellated chords never interpenetrate
  const makeGear = (name: string, r: number, color: string) =>
    certifiedPart(
      name,
      part(name)
        .cylinder({ r, h: 12, x: 0, y: 0, z: 0 })
        .union(p => p.cylinder({ r: 4.6, h: 14, x: 0, y: 0, z: -14 })).doc,
      'steel',
      color,
    );
  const g1Part = makeGear('reducer_g1', 14, '#81a1c1');
  const g2Part = makeGear('reducer_g2', 18, '#81a1c1');

  const g3Shoulder = certifiedPart(
    'reducer_g3_shoulder',
    part('reducer_g3_shoulder')
      .cylinder({ r: 22, h: 14, x: 0, y: 0, z: 0 })
      .union(p => p.cylinder({ r: 4.6, h: 14, x: 0, y: 0, z: -14 }))
      .union(p => p.box({ w: 115, d: 22, h: 14, x: 0, y: -11, z: 0 }))
      .hole(b => b.faces().facing('+z').largest(), { d: 10, x: 96, y: 0 }).doc,
    'al6061',
    '#88c0d0',
  );

  const forearmPart = certifiedPart(
    'forearm_wrist',
    part('forearm_wrist')
      .box({ w: 88, d: 52, h: 18, x: -14, y: -26, z: 0 })
      .union(p => p.cylinder({ r: 4.6, h: 12, x: 0, y: 0, z: -12 }))
      .hole(b => b.faces().facing('+z').largest(), { d: 10, x: 50, y: 0, type: 'blind', depth: 12 }).doc,
    'al6061',
    '#8fbcbb',
  );

  const pinionPart = certifiedPart(
    'gripper_pinion',
    part('gripper_pinion')
      .cylinder({ r: 12, h: 10, x: 0, y: 0, z: 0 })
      .union(p => p.cylinder({ r: 4.6, h: 10, x: 0, y: 0, z: -10 })).doc,
    'steel',
    '#d08770',
  );

  const jawPart = certifiedPart(
    'gripper_jaw',
    part('gripper_jaw').box({ w: 16, d: 12, h: 30, x: -8, y: -6, z: 0 }).doc,
    'ti64',
    '#ebcb8b',
  );

  let boltDoc = emptyDoc();
  boltDoc = withNode(boltDoc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 2.4 });
  boltDoc = withNode(boltDoc, { kind: 'extrude', sketch: 0, height: 10 });
  const boltShank = `${featureId(boltDoc.nodes, 1)}.side0`;
  boltDoc = withNode(boltDoc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 4.5 });
  boltDoc = withNode(boltDoc, { kind: 'extrude', sketch: 2, from: 10, height: 4 });
  const boltUnderHead = `${featureId(boltDoc.nodes, 3)}.bottom`;
  boltDoc = withNode(boltDoc, { kind: 'union', left: solid(1), right: solid(3) });
  const socketBolt = certifiedPart('flange_bolt', boltDoc, 'ss304', '#d8dee9');

  const asymBracket = certifiedPart(
    'asym_guard_bracket',
    part('asym_guard_bracket')
      .box({ w: 32, d: 18, h: 10, x: 0, y: 0, z: 0 })
      .union(p => p.box({ w: 10, d: 8, h: 24, x: 0, y: 10, z: 10 })).doc,
    'al6061',
    '#a3be8c',
  );

  const clampBlock = certifiedPart(
    'deck_clamp',
    part('deck_clamp').box({ w: 22, d: 18, h: 14, x: 0, y: 0, z: 0 }).doc,
    'steel',
    '#4c566a',
  );

  const fixturePlate = certifiedPart(
    'fixture_plate',
    part('fixture_plate').box({ w: 64, d: 44, h: 14, x: 0, y: 0, z: 0 }).doc,
    'al6061',
    '#b48ead',
  );

  const robotAsm = assembly('coupled_workcell_robot', baseDeck)
    .addPart('lift', liftPart, { at: Location.at([0, 0, 82]) })
    .addMate(
      'screw',
      { part: 'base', face: screwColFace },
      { part: 'lift', face: b => b.faces().curved().largest() },
      { pitchMmPerRev: 12 * Math.PI, hand: 'right' },
    )
    .addPart('g1', g1Part, { at: Location.at([36, 46, 94], [-90, 0, 0]) })
    .addMate(
      'concentric',
      { part: 'lift', face: b => b.faces().curved().nearestTo([36, 24, 12]) },
      { part: 'g1', face: b => b.faces().curved().smallest() },
    )
    .addMate(
      'coincident',
      { part: 'lift', face: b => b.faces().facing('+y').largest() },
      { part: 'g1', face: b => b.faces().planar().nearestTo([9, 0, 0]) },
    )
    .addPart('g2', g2Part, { at: Location.at([72, 46, 94], [-90, 0, 0]) })
    .addMate(
      'concentric',
      { part: 'lift', face: b => b.faces().curved().nearestTo([72, 24, 12]) },
      { part: 'g2', face: b => b.faces().curved().smallest() },
    )
    .addMate(
      'coincident',
      { part: 'lift', face: b => b.faces().facing('+y').largest() },
      { part: 'g2', face: b => b.faces().planar().nearestTo([11, 0, 0]) },
    )
    .addPart('g3', g3Shoulder, { at: Location.at([116, 46, 94], [-90, 0, 0]) })
    .addMate(
      'concentric',
      { part: 'lift', face: b => b.faces().curved().nearestTo([116, 24, 12]) },
      { part: 'g3', face: b => b.faces().curved().nearestTo([0, 0, -7]) },
    )
    .addMate(
      'coincident',
      { part: 'lift', face: b => b.faces().facing('+y').largest() },
      { part: 'g3', face: b => b.faces().facing('-z').largest() },
    )
    .addMate(
      'gear',
      { part: 'g1', face: b => b.faces().curved().largest() },
      { part: 'g2', face: b => b.faces().curved().largest() },
      { teethA: 16, teethB: 32 },
    )
    .addMate(
      'gear',
      { part: 'g2', face: b => b.faces().curved().largest() },
      { part: 'g3', face: b => b.faces().curved().largest() },
      { teethA: 20, teethB: 40 },
    )
    .addPart('forearm', forearmPart, { at: Location.at([212, 60, 94], [-90, 0, 0]) })
    .addMate(
      'concentric',
      { part: 'g3', face: b => b.faces().curved().nearestTo([96, 0, 7]) },
      { part: 'forearm', face: b => b.faces().curved().nearestTo([0, 0, -6]) },
    )
    .addMate(
      'coincident',
      { part: 'g3', face: b => b.faces().facing('+z').largest() },
      { part: 'forearm', face: b => b.faces().facing('-z').largest() },
    )
    .addPart('pinion', pinionPart, { at: Location.at([262, 78, 94], [-90, 0, 0]) })
    .addMate(
      'concentric',
      { part: 'forearm', face: b => b.faces().curved().nearestTo([50, 0, 11]) },
      { part: 'pinion', face: b => b.faces().curved().smallest() },
    )
    .addMate(
      'coincident',
      { part: 'forearm', face: b => b.faces().facing('+z').largest() },
      { part: 'pinion', face: b => b.faces().planar().nearestTo([8, 0, 0]) },
    )
    .addPart('jaw_l', jawPart, { at: Location.at([244, 78, 76], [-90, 0, 0]) })
    .addMate(
      'coincident',
      { part: 'forearm', face: b => b.faces().facing('+z').largest() },
      { part: 'jaw_l', face: b => b.faces().facing('-z') },
    )
    .addMate(
      'coincident',
      { part: 'forearm', face: b => b.faces().facing('-y').largest() },
      { part: 'jaw_l', face: b => b.faces().facing('-y') },
      { flip: true },
    )
    .addPart('jaw_r', jawPart, { at: Location.at([280, 78, 100], [-90, 0, 0]) })
    .addMate(
      'coincident',
      { part: 'forearm', face: b => b.faces().facing('+z').largest() },
      { part: 'jaw_r', face: b => b.faces().facing('-z') },
    )
    .addMate(
      'coincident',
      { part: 'forearm', face: b => b.faces().facing('+y').largest() },
      { part: 'jaw_r', face: b => b.faces().facing('+y') },
      { flip: true },
    )
    .addMate(
      'rack-pinion',
      { part: 'pinion', face: b => b.faces().curved().largest() },
      { part: 'jaw_l', face: b => b.faces().facing('+x') },
      { pitchRadius: 14 },
    )
    .addMate(
      'rack-pinion',
      { part: 'pinion', face: b => b.faces().curved().largest() },
      { part: 'jaw_r', face: b => b.faces().facing('+x') },
      { pitchRadius: 14, reverse: true },
    )
    .frames({
      tcp: { link: 'forearm', at: Location.at([50, 0, 32]), kind: 'tool' },
      jaw_l_tip: { link: 'jaw_l', at: Location.at([0, 0, 30]), kind: 'tool' },
      jaw_r_tip: { link: 'jaw_r', at: Location.at([0, 0, 30]), kind: 'tool' },
    });

  assert.deepEqual(robotAsm.problems(), []);

  const rawTree = treeOf(robotAsm.doc);
  const jointSettings: Record<string, { lower: number; upper: number; effort: number; velocity: number }> = {};
  for (const j of rawTree.joints) {
    if (j.type === 'fixed') continue;
    jointSettings[j.key] = j.type === 'prismatic'
      ? { lower: -80, upper: 80, effort: 900, velocity: 450 }
      : { lower: -175, upper: 175, effort: 140000, velocity: 300 };
  }
  const robot = robotAsm.robot().setJoints({ joints: jointSettings });
  const rDoc = solveDoc(robot.doc).doc;
  const rTree = treeOf(rDoc);
  assert.deepEqual(rTree.problems, []);
  const rKeys = coordinates(rTree);
  assert.equal(rKeys.length, 4);
  const [jLeadscrew, jG1, jForearm, jPinion] = rKeys;

  const urdfOut = urdfOf(rDoc, 'coupled_workcell');
  const mjcfOut = mjcfOf(rDoc, 'coupled_workcell', { defaultDamping: 0.25, defaultActuatorKind: 'position' });
  const sdfOut = sdfOf(rDoc, 'coupled_workcell');
  const usdOut = usdOf(rDoc, 'coupled_workcell');
  assert.deepEqual(urdfOut.check, []);
  assert.deepEqual(mjcfOut.check, []);
  assert.equal(sdfOut.ok, true);
  assert.equal(usdOut.ok, true);
  if (sdfOut.ok && usdOut.ok) {
    const qPose = { [jLeadscrew]: 0.45, [jG1]: -1.0, [jForearm]: 0.4, [jPinion]: 0.3 };
    const fkNat = forwardKinematics(rTree, qPose);
    const qExp = Object.fromEntries(Object.entries(qPose).map(([k, v]) => [sdfOut.names.joints[k], v]));
    const uModel = readUrdf(urdfOut.urdf, new Set(urdfOut.files.map(f => f.path))).model!;
    const uFk0 = urdfFk(uModel, {});
    const uFk1 = urdfFk(uModel, qExp);
    const sFk0 = modelFk(readSdf(sdfOut.sdf), {});
    const sFk1 = modelFk(readSdf(sdfOut.sdf), qExp);
    const dFk0 = modelFk(readUsda(usdOut.usda), {});
    const dFk1 = modelFk(readUsda(usdOut.usda), qExp);
    for (const l of rTree.links) {
      if (l.part === null) continue;
      const M = fkNat.motions.get(l.id)!;
      for (const [linkNames, p0, p1] of [
        [sdfOut.names.links, uFk0, uFk1],
        [sdfOut.names.links, sFk0, sFk1],
        [usdOut.names.links, dFk0, dFk1],
      ] as const) {
        const ln = linkNames[l.id];
        const a0 = p0.get(ln)!;
        const a1 = p1.get(ln)!;
        const o0 = 't' in a0 ? a0.t : a0.o;
        const o1 = 't' in a1 ? a1.t : a1.o;
        const want = applyTo(M, [o0[0] * 1000, o0[1] * 1000, o0[2] * 1000]);
        assert.ok(Math.hypot(o1[0] - want[0] * 1e-3, o1[1] - want[1] * 1e-3, o1[2] - want[2] * 1e-3) < 1e-8);
      }
    }
  }

  const jawLId = robotAsm.idOf('jaw_l');
  assert.equal(unknownsOf(pathTo(rTree, jawLId), rTree).length, 4);
  const qTarget = { [jLeadscrew]: 0.55, [jG1]: -0.8, [jForearm]: 0.5, [jPinion]: 0.65 };
  const tipGoal = framePoses(rTree, forwardKinematics(rTree, qTarget).motions).get('jaw_l_tip')!;
  const ikRes = solveIk(
    rTree,
    frameTarget(rTree, 'jaw_l_tip', { R: Float64Array.from(tipGoal.R), t: Float64Array.from(tipGoal.o) }, 'position'),
  );
  assert.equal(ikRes.reached, true);
  assert.ok(ikRes.errorM <= IK_POSITION_TOL_M);
  const ikTcp = solveIk(
    rTree,
    frameTarget(
      rTree,
      'tcp',
      {
        R: Float64Array.from(framePoses(rTree, forwardKinematics(rTree, qTarget).motions).get('tcp')!.R),
        t: Float64Array.from(framePoses(rTree, forwardKinematics(rTree, qTarget).motions).get('tcp')!.o),
      },
      'pose',
    ),
    { [jLeadscrew]: 0.4, [jG1]: -0.6, [jForearm]: 0.35 },
  );
  assert.equal(ikTcp.reached, true);
  assert.ok(ikTcp.errorM <= IK_POSITION_TOL_M && ikTcp.errorRad <= IK_ANGLE_TOL_RAD);
  const ws = workspaceMap(rTree, { frame: 'jaw_l_tip', samples: 48, h: 30 });
  assert.ok(ws.voxels.length > 8 && jPinion in ws.ranges);

  const rView = viewOf(rDoc);
  const partLookup = (id: string) => {
    if (id === 'base') return { doc: rDoc, bodies: rView.bodies, position: [0, 0, 0], rotation: [0, 0, 0] };
    const inst = rDoc.instances?.find(x => x.id === id);
    if (!inst) return null;
    return { doc: inst.doc, bodies: rView.parts.get(id) ?? [], position: inst.position, rotation: inst.rotation };
  };
  const massesMap = linkMasses(rTree, partLookup);
  const bodiesMap = linkBodies(rTree, partLookup);
  const zero = Object.fromEntries(rKeys.map(k => [k, 0]));
  const gVec: V3 = [1.5, -1.2, -STANDARD_GRAVITY];
  const grav = gravityTorques(rTree, massesMap, qTarget, gVec);
  const rneaHold = rnea(rTree, bodiesMap, qTarget, zero, zero, gVec);
  for (const k of rKeys) assert.ok(Math.abs(rneaHold[k] - grav.generalized[k]) < 1e-11);
  const mm = massMatrix(rTree, bodiesMap, qTarget);
  assert.equal(mm.keys.length, 4);

  const sMotion = moveMotion(rTree, zero, qTarget, 's-curve', () => ({ velocity: 2.0, acceleration: 6.0, jerk: 30.0 }));
  let workJ = 0;
  for (const seg of sMotion.profile!.segments) {
    const N = 64;
    const h = (seg.t1 - seg.t0) / N;
    if (h <= 0) continue;
    let sum = 0;
    for (let i = 0; i <= N; i++) {
      const st = moveState(sMotion, seg, seg.t0 + i * h);
      const tau = rnea(rTree, bodiesMap, st.q, st.qd, st.qdd, gVec);
      let pwr = 0;
      for (const k of rKeys) pwr += st.qd[k] * tau[k];
      sum += (i === 0 || i === N ? 1 : i % 2 === 1 ? 4 : 2) * pwr;
    }
    workJ += (sum * h) / 3;
  }
  const potEnergy = (qVal: Readonly<Record<string, number>>) => {
    const fk = forwardKinematics(rTree, qVal);
    let V = 0;
    for (const [id, m] of massesMap) {
      if (!(m.massKg > 0)) continue;
      const c = applyTo(fk.motions.get(id)!, m.com);
      V += -m.massKg * (gVec[0] * c[0] + gVec[1] * c[1] + gVec[2] * c[2]) * 1e-3;
    }
    return V;
  };
  assert.ok(Math.abs(workJ - (potEnergy(qTarget) - potEnergy(zero))) < 1e-7);

  const designRep = checkDesign(rTree, bodiesMap, null, {
    moves: [{ from: zero, to: qTarget, profile: 's-curve', limits: { velocity: 2.0, acceleration: 6.0, jerk: 30.0 } }],
  });
  assert.ok(designRep.consistency.every(c => c.ok));

  // Expand into Full 22-Occurrence Industrial Workcell
  let workcell = robotAsm
    .addPart('flange_bolt', socketBolt, { at: Location.at([42, 0, 24]) })
    .addMate('concentric', { part: 'base', face: flangeBoltHole }, { part: 'flange_bolt', face: boltShank })
    .addMate('coincident', { part: 'base', face: bedTopFace }, { part: 'flange_bolt', face: boltUnderHead })
    .pattern('flange_bolt', { kind: 'circular', axis: [0, 0, 1], origin: [0, 0, 24], count: 6, angle: 60 });
  workcell = workcell.skipOccurrence('flange_bolt 4');

  workcell = workcell
    .addPart('deck_clamp', clampBlock, { at: Location.at([-105, -90, 24]) })
    .addMate('coincident', { part: 'base', face: bedTopFace }, { part: 'deck_clamp', face: b => b.faces().facing('-z') })
    .lock('deck_clamp', 'base')
    .pattern('deck_clamp', { kind: 'linear', direction: [0, 1, 0], spacing: 75, count: 3 });

  // Place fixture_pallet cleanly at [160..224, -45..-1, 24..38], clear of raised bosses & mirrored brackets
  workcell = workcell
    .addPart('fixture_pallet', fixturePlate, { at: Location.at([160, -45, 24]) })
    .addMate(
      'distance',
      { part: 'base', face: bedTopFace },
      { part: 'fixture_pallet', face: b => b.faces().facing('-z') },
      { distance: 0 },
    )
    .addMate(
      'distance',
      { part: 'base', face: bedSideXMin },
      { part: 'fixture_pallet', face: b => b.faces().facing('-x') },
      { distance: 280, flip: true },
    )
    .addMate(
      'distance',
      { part: 'base', face: bedSideYMin },
      { part: 'fixture_pallet', face: b => b.faces().facing('-y') },
      { distance: 85, flip: true },
    );
  const palletPos = workcell.placements().find(p => p.name === 'fixture_pallet')!.position;
  workcell = workcell.cut({
    name: 'pallet_dowel_bore',
    profile: { kind: 'circle', radius: 6 },
    at: [palletPos[0] + 32, palletPos[1] + 22, 50],
    dir: [0, 0, -1],
    depth: 'through',
    parts: ['fixture_pallet'],
  });
  assert.equal(workcell.cuts().length, 1);

  // Place asymmetric guard seeds at Y = 62 (so mirrored copies across Y = 0 land at Y = -62..-80, clear of Y = -118..-106 bosses)
  workcell = workcell
    .addPart('guard_handed_seed', asymBracket, { at: Location.at([90, 62, 24]) })
    .addMate('coincident', { part: 'base', face: bedTopFace }, { part: 'guard_handed_seed', face: b => b.faces().facing('-z') })
    .lock('guard_handed_seed', 'base')
    .addPart('guard_unhanded_seed', asymBracket, { at: Location.at([170, 62, 24]) })
    .addMate('coincident', { part: 'base', face: bedTopFace }, { part: 'guard_unhanded_seed', face: b => b.faces().facing('-z') })
    .lock('guard_unhanded_seed', 'base');

  const handedSeedId = workcell.idOf('guard_handed_seed');
  const unhandedSeedId = workcell.idOf('guard_unhanded_seed');
  let mirroredDoc = addInstanceMirror(workcell.doc, {
    seed: handedSeedId,
    plane: { origin: [0, 0, 0], normal: [0, 1, 0] },
    handed: true,
  }).doc;
  mirroredDoc = addInstanceMirror(mirroredDoc, {
    seed: unhandedSeedId,
    plane: { origin: [0, 0, 0], normal: [0, 1, 0] },
    handed: false,
  }).doc;
  assert.equal(mirroredDoc.instanceMirrors?.length, 2);
  const handedCopy = mirroredDoc.instances!.find(i => i.name === 'guard_handed_seed (Mirror)')!;
  const unhandedCopy = mirroredDoc.instances!.find(i => i.name === 'guard_unhanded_seed (Mirror)')!;
  assert.equal(handedCopy.doc.nodes.length, asymBracket.doc.nodes.length + 1);
  assert.equal(unhandedCopy.doc.nodes.length, asymBracket.doc.nodes.length);
  assert.match(declaredContact(mirroredDoc, 'base', handedCopy.id) ?? '', /inherited via mirror/);
  assert.match(declaredContact(mirroredDoc, 'base', unhandedCopy.id) ?? '', /inherited via mirror/);

  workcell = new (workcell.constructor as new (name: string, doc: StudioDoc) => typeof workcell)(
    workcell.name,
    mirroredDoc,
  );
  assert.ok(workcell.parts().length >= 22, `expected >= 22 occurrences, got ${workcell.parts().length}`);

  const clampBodyKey = Object.keys(clampBlock.doc.bodies ?? {})[0];
  workcell = workcell.setPartLook('deck_clamp', clampBodyKey, { material: 'ti64', color: '#88c0d0' });

  const distMate = workcell.doc.mates!.find(m => m.kind === 'distance' && m.distance === 0)!;
  workcell = workcell
    .inputs({
      pallet_height: {
        type: 'number',
        unit: 'mm',
        default: 0,
        min: 0,
        max: 30,
        bindings: [{ to: 'mate', mate: distMate.id, field: 'distance' }],
      },
    })
    .variants({ low_station: { pallet_height: 0 }, high_station: { pallet_height: 16 } });
  const raisedVariant = workcell.variant({ pallet_height: 16 });
  assert.deepEqual(raisedVariant.problems(), []);
  const z0 = workcell.placements().find(p => p.name === 'fixture_pallet')!.position[2];
  const z1 = raisedVariant.placements().find(p => p.name === 'fixture_pallet')!.position[2];
  assert.ok(Math.abs(Math.abs(z1 - z0) - 16) < 1e-6);

  const placedNames = workcell.parts().filter(p => p.id !== 'base').map(p => p.name);
  const st1 = ['lift', 'g1', 'g2', 'g3'];
  const st2 = ['forearm', 'pinion', 'jaw_l', 'jaw_r'];
  const st3 = placedNames.filter(n => n.startsWith('flange_bolt') || n.startsWith('deck_clamp'));
  const st4 = placedNames.filter(n => ![...st1, ...st2, ...st3].includes(n));
  workcell = workcell
    .step({ name: 'Step 1 — Leadscrew Elevator & 3-Gear Reducer', parts: st1, explode: 0.25 })
    .step({ name: 'Step 2 — Forearm & Dual Rack-Pinion Gripper', parts: st2, explode: 0.45 })
    .step({ name: 'Step 3 — Fastener Ring & Deck Clamps', parts: st3, explode: 0.65 })
    .step({ name: 'Step 4 — Pallet & Mirrored Guards', parts: st4, explode: 0.85 });
  assert.equal(workcell.steps().length, 4);
  assert.deepEqual(workcell.stepState(3).unassigned, []);
  assert.deepEqual(workcell.stepProblems(), []);

  workcell = workcell.drawingSettings({
    scope: { kind: 'assembly' },
    sheet: 'A3',
    scale: 'auto',
    views: ['front', 'top', 'right', 'iso'],
    balloons: true,
    tables: [{ id: 'bom_main', from: 'bom', title: 'Coupled Workcell BOM' }],
    title: 'Extreme Coupled Multi-Mechanism Workcell',
  });
  const dwg = workcell.drawing();
  assert.ok(dwg.svg.includes('<svg') && dwg.svg.length > 2000);
  assert.ok(dwg.dxf.includes('SECTION') && dwg.dxf.includes('AC1015'));
  assert.ok(dwg.pdf instanceof Uint8Array && dwg.pdf.byteLength > 1000);
  assert.equal(new TextDecoder().decode(dwg.pdf.subarray(0, 5)), '%PDF-');

  const viceSubAsm = assembly('vice_subasm', fixturePlate)
    .addPart('vice_jaw_l', jawPart, { at: Location.at([14, 22, 14]) })
    .addMate('coincident', { part: 'base', face: b => b.faces().facing('+z') }, { part: 'vice_jaw_l', face: b => b.faces().facing('-z') })
    .addMate('coincident', { part: 'base', face: b => b.faces().facing('-y') }, { part: 'vice_jaw_l', face: b => b.faces().facing('-y') }, { flip: true })
    .addPart('vice_jaw_r', jawPart, { at: Location.at([50, 22, 14]) })
    .addMate('coincident', { part: 'base', face: b => b.faces().facing('+z') }, { part: 'vice_jaw_r', face: b => b.faces().facing('-z') })
    .addMate('coincident', { part: 'base', face: b => b.faces().facing('-y') }, { part: 'vice_jaw_r', face: b => b.faces().facing('+y') }, { flip: true });
  let nestedDoc: StudioDoc = {
    ...baseDeck.doc,
    instances: [
      { id: 'v_shut', name: 'Vice Shut', doc: viceSubAsm.doc, position: [60, -70, 24], rotation: [0, 0, 0], grounded: true },
      { id: 'v_open', name: 'Vice Open', doc: viceSubAsm.doc, position: [160, -70, 24], rotation: [0, 0, 0], grounded: true },
    ],
  };
  const [vjL, vjR] = instanceJointsOf(nestedDoc, 'v_open').joints.map(j => j.key);
  nestedDoc = setInstanceRigidity(nestedDoc, { part: 'v_open', rigidity: 'flexible' }).doc;
  nestedDoc = setInstanceJoints(nestedDoc, { part: 'v_open', joints: { [vjL]: -7, [vjR]: 9 } }).doc;
  const gapShut = Math.abs(bodyDocOf(nestedDoc.instances![0]).instances![1].position[0] - bodyDocOf(nestedDoc.instances![0]).instances![0].position[0]);
  const gapOpen = Math.abs(bodyDocOf(nestedDoc.instances![1]).instances![1].position[0] - bodyDocOf(nestedDoc.instances![1]).instances![0].position[0]);
  assert.ok(Math.abs(gapOpen - gapShut - 16) < 1e-6);

  const flatEv = evaluateDoc(flattenAssembly(workcell.doc), 1);
  assert.equal(flatEv.ok, true);
  assert.equal(flatEv.bodies.length, workcell.parts().length);

  const asmCheck = await checkAssembly(workcell.doc, evalPart, { requireComplete: true });
  assert.equal(asmCheck.verdict, 'pass', JSON.stringify(asmCheck.findings));
  assert.equal(asmCheck.findings.filter(f => f.code === 'PARTS_MEET' || f.code === 'PARTS_TOUCH').length, 0);

  const bv = await bomView(workcell.doc, evalPart);
  const bom = deriveBom(bv);
  assert.deepEqual(checkBom(bv, bom), []);
  assert.ok(Math.abs(asmCheck.mass - bom.totalMass) < 1e-2);

  const bcadBytes = encodeStudioFile(workcell.doc);
  const reopened = await readStudioFile(bcadBytes);
  assert.ok('doc' in reopened);
  assert.equal(reopened.doc.instances?.length, workcell.doc.instances?.length);
  assert.equal(reopened.doc.instanceMirrors?.length, 2);
});
