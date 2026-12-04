import test from 'node:test';
import assert from 'node:assert/strict';
import { booleanAnalytic, brepMassProperties, evaluateCadPart, exportStep, importStep } from '@barocss/cad';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { encodeStudioFile, readStudioWorkingCopy } from '../src/engine/container';
import type { StudioDoc } from '../src/doc/types';
import {
  checkPcbEnclosureFit,
  parsePcbEnclosureFitSpec,
} from '../src/io/pcbEnclosureFit';
import {
  evaluateStepAssemblyBodies,
  parsePcbStepManifest,
} from '../src/io/pcbStepCheck';

const FIT_FIXTURE_DIR = resolve(import.meta.dirname, 'fixtures/pcb-enclosure-fit');
const KICAD_FIXTURE_DIR = resolve(import.meta.dirname, 'fixtures/kicad-step-reference');
const PROVENANCE = JSON.parse(readFileSync(join(FIT_FIXTURE_DIR, 'PROVENANCE.json'), 'utf8')) as {
  hashesSha256: Record<string, string>;
  byteLengths: Record<string, number>;
};

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

const loadDoc = (name: string): StudioDoc =>
  JSON.parse(readFileSync(join(FIT_FIXTURE_DIR, name), 'utf8')) as StudioDoc;

const loadFitSpec = (name: string) =>
  parsePcbEnclosureFitSpec(readFileSync(join(FIT_FIXTURE_DIR, name), 'utf8'));

const loadManifest = () =>
  parsePcbStepManifest(readFileSync(join(KICAD_FIXTURE_DIR, 'ref-board-v1.manifest.json'), 'utf8'));

test('PCB enclosure fit fixtures match pinned SHA-256 provenance and byte lengths', () => {
  for (const [file, expectedHash] of Object.entries(PROVENANCE.hashesSha256)) {
    const text = readFileSync(join(FIT_FIXTURE_DIR, file), 'utf8');
    assert.equal(sha256(text), expectedHash, `SHA-256 mismatch for ${file}`);
    assert.equal(Buffer.byteLength(text, 'utf8'), PROVENANCE.byteLengths[file], `byte length mismatch for ${file}`);
  }
});

test('nominal PCB enclosure assembly passes all checks, survives .bcad round-trip, and does not mutate doc', async () => {
  const doc = loadDoc('enclosure-ref-v1.bcad');
  const before = structuredClone(doc);
  const spec = loadFitSpec('enclosure-fit-passage.fit.json');
  const manifest = loadManifest();

  const evaluated = evaluateStepAssemblyBodies(doc);
  const report = checkPcbEnclosureFit(doc, evaluated, spec, manifest);

  // Read-only check must never modify doc
  assert.deepEqual(doc, before);
  assert.equal(report.readOnly, true);

  // Scope audit documents existing base-body-only interference limit
  assert.equal(report.scopeAudit.checkInterferenceScope, 'root-base-bodies-only');
  assert.equal(report.scopeAudit.rootBodyCount, 0);
  assert.equal(report.scopeAudit.placedInstanceCount, 3);
  assert.equal(report.scopeAudit.resolvedOccurrenceCount, 8);

  // Overall fit pass
  assert.equal(report.fitStatus, 'pass');
  assert.equal(report.fitLabel, 'FIT PASS');
  assert.equal(report.datumCheck.status, 'pass');
  assert.ok(Math.abs(report.datumCheck.boardBottomZMM! - 4.0) < 1e-6);
  assert.ok(Math.abs(report.datumCheck.seatingGapMM!) < 1e-6);

  // 4/4 asymmetric mounting holes aligned within tolerance
  assert.equal(report.summary.holesPass, 4);
  assert.equal(report.summary.holesFail, 0);
  assert.equal(report.summary.holesUntested, 0);
  for (const h of report.mountingHoles) {
    assert.deepEqual(h.passage, { status: 'pass', overlapVolumeMM3: 0 });
    assert.equal(h.status, 'pass', `${h.id} expected pass: ${h.reason}`);
    assert.ok(h.centerOffsetMM! < 1e-4, `${h.id} centerOffset=${h.centerOffsetMM}`);
    assert.ok(Math.abs(h.pcbDiameterMM! - 3.2) < 1e-4);
    assert.ok(Math.abs(h.enclosureBoreDiameterMM! - 3.2) < 1e-4);
    assert.ok(Math.abs(h.enclosureBossDiameterMM! - 6.0) < 1e-4);
  }

  // Lid clearance over tallest U1 (top Z=13.1 vs ceiling Z=16.0 -> +2.90 mm)
  assert.equal(report.lidClearance.status, 'pass');
  assert.equal(report.lidClearance.tallestRefdes, 'U1');
  assert.ok(Math.abs(report.lidClearance.componentTopZMM! - 13.1) < 1e-4);
  assert.ok(Math.abs(report.lidClearance.lidInnerZMM! - 16.0) < 1e-4);
  assert.ok(Math.abs(report.lidClearance.clearanceMM! - 2.9) < 1e-4);
  assert.equal(report.lidClearance.overlapVolumeMM3, 0);

  // Connector opening 10x6 mm + 3.5 mm nose plug shoulder clear at Y=-0.5 mm (+0.50 mm)
  const port = report.connectorPorts[0];
  assert.equal(port.status, 'pass');
  assert.equal(port.occluded, false);
  assert.ok(Math.abs(port.actualOpeningCenterUVMM![0] - 30.0) < 0.02);
  assert.ok(Math.abs(port.actualOpeningCenterUVMM![1] - 7.2) < 0.02);
  assert.ok(Math.abs(port.actualOpeningSizeUVMM![0] - 10.0) < 0.02);
  assert.ok(Math.abs(port.actualOpeningSizeUVMM![1] - 6.0) < 0.02);
  assert.equal(port.cablePlug.status, 'pass');
  assert.equal(port.cablePlug.evaluated, true);
  assert.ok(Math.abs(port.cablePlug.shoulderCoordMM! - (-0.5)) < 1e-6);
  assert.ok(Math.abs(port.cablePlug.axialShoulderClearanceMM! - 0.5) < 1e-6);
  assert.equal(port.cablePlug.noseOverlapVolumeMM3, 0);
  assert.equal(port.cablePlug.shoulderOverlapVolumeMM3, 0);

  // RefBoard_PCB flush on standoffs is classified as 'touching' (0 mm³ overlap), never clash
  assert.equal(report.summary.clashes, 0);
  assert.ok(report.summary.touching >= 1);
  const boardToBase = report.assemblyPairs.find(p => p.aName === 'RefBoard_PCB' && p.bName === 'Enclosure_Base');
  assert.equal(boardToBase?.status, 'touching');
  assert.equal(boardToBase?.overlapVolumeMM3, 0);

  // .bcad Save / Reopen round-trip preserves identical PASS metrics
  const saved = encodeStudioFile(doc);
  const reopened = await readStudioWorkingCopy(saved);
  assert.ok(!('error' in reopened));
  const reopenedReport = checkPcbEnclosureFit(reopened.doc, evaluateStepAssemblyBodies(reopened.doc), spec, manifest);
  assert.equal(reopenedReport.fitStatus, 'pass');
  assert.equal(reopenedReport.summary.holesPass, 4);
  assert.ok(Math.abs(reopenedReport.lidClearance.clearanceMM! - 2.9) < 1e-4);
  assert.equal(reopenedReport.connectorPorts[0].cablePlug.status, 'pass');
});

test('mounting hole misalignment (ΔX +0.25 mm isolated and +1.50 mm) reports exact center offset failures', () => {
  const baseDoc = loadDoc('enclosure-ref-v1.bcad');
  const spec = loadFitSpec('enclosure-fit-nominal.fit.json');
  const manifest = loadManifest();

  // +0.25 mm X shift isolates mounting hole failure (5x hole tol) while J1 still meets 0.50 mm port margin (0.55 mm left)
  const shifted025: StudioDoc = {
    ...baseDoc,
    instances: baseDoc.instances!.map(i =>
      i.id === 'pcb_asm' ? { ...i, position: [55.25, 38, 4] as [number, number, number] } : i,
    ),
  };
  const r025 = checkPcbEnclosureFit(shifted025, evaluateStepAssemblyBodies(shifted025), spec, manifest);
  assert.equal(r025.fitStatus, 'fail');
  assert.equal(r025.summary.holesPass, 0);
  assert.equal(r025.summary.holesFail, 4);
  for (const h of r025.mountingHoles) {
    assert.equal(h.status, 'fail');
    assert.ok(Math.abs(h.centerDeltaMM![0] - 0.25) < 1e-4);
    assert.ok(Math.abs(h.centerOffsetMM! - 0.25) < 1e-4);
  }
  assert.equal(r025.lidClearance.status, 'pass');
  assert.equal(r025.connectorPorts[0].status, 'pass');

  // +1.50 mm X shift fails mounting holes AND port cutout margin
  const shifted15: StudioDoc = {
    ...baseDoc,
    instances: baseDoc.instances!.map(i =>
      i.id === 'pcb_asm' ? { ...i, position: [56.5, 38, 4] as [number, number, number] } : i,
    ),
  };
  const r15 = checkPcbEnclosureFit(shifted15, evaluateStepAssemblyBodies(shifted15), spec, manifest);
  assert.equal(r15.fitStatus, 'fail');
  assert.equal(r15.summary.holesFail, 4);
  assert.ok(Math.abs(r15.mountingHoles[0].centerOffsetMM! - 1.5) < 1e-4);
  assert.equal(r15.connectorPorts[0].status, 'fail');
});

test('lid interference (lowered lid -4.0 mm) detects exact overlap volume and negative clearance', () => {
  const baseDoc = loadDoc('enclosure-ref-v1.bcad');
  const spec = loadFitSpec('enclosure-fit-nominal.fit.json');
  const manifest = loadManifest();

  // Lower lid Z by -4.0 mm -> inner ceiling Z=12.0 mm vs U1 top Z=13.1 mm -> -1.10 mm, 8*6*1.1 = 52.8 mm³
  const loweredLidDoc: StudioDoc = {
    ...baseDoc,
    instances: baseDoc.instances!.map(i =>
      i.id === 'enc_lid' ? { ...i, position: [0, 0, -4] as [number, number, number] } : i,
    ),
  };
  const report = checkPcbEnclosureFit(loweredLidDoc, evaluateStepAssemblyBodies(loweredLidDoc), spec, manifest);
  assert.equal(report.fitStatus, 'fail');
  assert.equal(report.lidClearance.status, 'fail');
  assert.ok(Math.abs(report.lidClearance.lidInnerZMM! - 12.0) < 1e-4);
  assert.ok(Math.abs(report.lidClearance.clearanceMM! - (-1.1)) < 1e-4);
  assert.ok(Math.abs(report.lidClearance.overlapVolumeMM3! - 52.8) < 0.05);
  assert.ok(report.summary.clashes >= 1);
  const u1LidPair = report.assemblyPairs.find(p => p.aName === 'U1' && p.bName === 'Enclosure_Lid');
  assert.equal(u1LidPair?.status, 'overlap');
  assert.ok(Math.abs(u1LidPair!.overlapVolumeMM3! - 52.8) < 0.05);

  // Lower lid Z by -2.5 mm -> ceiling Z=13.5 mm (+0.40 mm clearance < 1.00 mm minimum -> fail with 0 mm³ overlap)
  const tightLidDoc: StudioDoc = {
    ...baseDoc,
    instances: baseDoc.instances!.map(i =>
      i.id === 'enc_lid' ? { ...i, position: [0, 0, -2.5] as [number, number, number] } : i,
    ),
  };
  const tightReport = checkPcbEnclosureFit(tightLidDoc, evaluateStepAssemblyBodies(tightLidDoc), spec, manifest);
  assert.equal(tightReport.fitStatus, 'fail');
  assert.equal(tightReport.lidClearance.status, 'fail');
  assert.ok(Math.abs(tightReport.lidClearance.clearanceMM! - 0.4) < 1e-4);
  assert.equal(tightReport.lidClearance.overlapVolumeMM3, 0);
});

test('port contrast specimen distinguishes occluded port, blocked 2.0 mm plug shoulder (36 mm³), and clear 3.5 mm plug', () => {
  const nominalDoc = loadDoc('enclosure-ref-v1.bcad');
  const occludedDoc = loadDoc('enclosure-ref-v1-port-occluded.bcad');
  const nominalSpec = loadFitSpec('enclosure-fit-nominal.fit.json');
  const shortNoseSpec = loadFitSpec('enclosure-fit-short-nose.fit.json');
  const manifest = loadManifest();

  // 1. Solid front wall blocks port opening entirely
  const occludedReport = checkPcbEnclosureFit(occludedDoc, evaluateStepAssemblyBodies(occludedDoc), nominalSpec, manifest);
  assert.equal(occludedReport.fitStatus, 'fail');
  assert.equal(occludedReport.connectorPorts[0].occluded, true);
  assert.equal(occludedReport.connectorPorts[0].status, 'fail');

  // 2. Port cutout 10x6 mm passes for J1, but 2.0 mm plug nose pushes 12x8 mm shoulder to Y=1.0 mm (overlap 36 mm³)
  const blockedPlugReport = checkPcbEnclosureFit(nominalDoc, evaluateStepAssemblyBodies(nominalDoc), shortNoseSpec, manifest);
  assert.equal(blockedPlugReport.fitStatus, 'fail');
  const blockedPort = blockedPlugReport.connectorPorts[0];
  assert.equal(blockedPort.status, 'pass');
  assert.equal(blockedPort.occluded, false);
  assert.equal(blockedPort.cablePlug.status, 'fail');
  assert.equal(blockedPort.cablePlug.evaluated, true);
  assert.ok(Math.abs(blockedPort.cablePlug.shoulderCoordMM! - 1.0) < 1e-6);
  assert.ok(Math.abs(blockedPort.cablePlug.axialShoulderClearanceMM! - (-1.0)) < 1e-6);
  assert.equal(blockedPort.cablePlug.noseOverlapVolumeMM3, 0);
  assert.ok(Math.abs(blockedPort.cablePlug.shoulderOverlapVolumeMM3! - 36.0) < 0.05);
});

test('missing component (U2), omitted cablePlug, and unsupported mesh/bore geometry stay Untested (미검사), never Pass', () => {
  const nominalDoc = loadDoc('enclosure-ref-v1.bcad');
  const missingU2Doc = loadDoc('enclosure-ref-v1-missing-u2.bcad');
  const nominalSpec = loadFitSpec('enclosure-fit-nominal.fit.json');
  const noPlugSpec = loadFitSpec('enclosure-fit-no-plug.fit.json');
  const manifest = loadManifest();

  // 1. No synthetic cable plug declared -> cable insertion check stays Untested (미검사)
  const noPlugReport = checkPcbEnclosureFit(nominalDoc, evaluateStepAssemblyBodies(nominalDoc), noPlugSpec, manifest);
  assert.equal(noPlugReport.fitStatus, 'untested');
  assert.equal(noPlugReport.fitLabel, 'UNTESTED · 미검사');
  assert.equal(noPlugReport.summary.holesPass, 4);
  assert.equal(noPlugReport.lidClearance.status, 'pass');
  assert.equal(noPlugReport.connectorPorts[0].status, 'pass');
  assert.equal(noPlugReport.connectorPorts[0].cablePlug.status, 'untested');
  assert.equal(noPlugReport.connectorPorts[0].cablePlug.evaluated, false);

  // 2. Missing populated component U2 -> Untested (미검사) even when U1/J1/holes pass
  const missingReport = checkPcbEnclosureFit(missingU2Doc, evaluateStepAssemblyBodies(missingU2Doc), nominalSpec, manifest);
  assert.equal(missingReport.fitStatus, 'untested');
  assert.equal(missingReport.fitLabel, 'UNTESTED · 미검사');
  assert.deepEqual(missingReport.missingManifestComponents, ['U2']);

  // 3. Unsupported mesh-only / tessellated body (volumeBasis.method = 'tessellated', areaBasis = 'display mesh') -> Untested (미검사)
  const evalBase = evaluateStepAssemblyBodies(nominalDoc);
  const meshOnlyLidBodies = evalBase.instanceBodies.get('enc_lid')!.map(b => ({
    ...b,
    volumeBasis: { method: 'tessellated' as const, bound: 0.1 },
    areaBasis: 'display mesh' as const,
  }));
  const meshMap = new Map(evalBase.instanceBodies);
  meshMap.set('enc_lid', meshOnlyLidBodies);
  const meshOnlyReport = checkPcbEnclosureFit(
    nominalDoc,
    { rootBodies: evalBase.rootBodies, instanceBodies: meshMap },
    nominalSpec,
    manifest,
  );
  assert.equal(meshOnlyReport.fitStatus, 'untested');
  assert.equal(meshOnlyReport.lidClearance.status, 'untested');
  assert.ok(meshOnlyReport.summary.untestedPairs >= 1);

  // 4. Unsupported bore lacking analytic cylinder metadata -> mounting holes Untested (미검사)
  const pcbBodiesNoExact = evalBase.instanceBodies.get('pcb_asm')!.map(b => ({
    ...b,
    mesh: {
      ...b.mesh,
      faces: b.mesh.faces.map(f => (f.exact?.kind === 'cylinder' ? { ...f, exact: undefined } : f)),
    },
  }));
  const noExactMap = new Map(evalBase.instanceBodies);
  noExactMap.set('pcb_asm', pcbBodiesNoExact);
  const noExactReport = checkPcbEnclosureFit(
    nominalDoc,
    { rootBodies: evalBase.rootBodies, instanceBodies: noExactMap },
    nominalSpec,
    manifest,
  );
  assert.equal(noExactReport.fitStatus, 'untested');
  assert.equal(noExactReport.summary.holesUntested, 4);
});

test('parsePcbEnclosureFitSpec rejects invalid JSON, bad insertion axis, and non-positive plug dimensions', () => {
  assert.throws(() => parsePcbEnclosureFitSpec('{bad'), /not valid JSON/);
  const raw = JSON.parse(readFileSync(join(FIT_FIXTURE_DIR, 'enclosure-fit-nominal.fit.json'), 'utf8'));
  raw.connectorPorts[0].insertionAxis = '+Z';
  assert.throws(() => parsePcbEnclosureFitSpec(raw), /insertionAxis must be \+Y, -Y, \+X, or -X/);
  raw.connectorPorts[0].insertionAxis = '+Y';
  raw.connectorPorts[0].cablePlug.noseLengthMM = 0;
  assert.throws(() => parsePcbEnclosureFitSpec(raw), /positive noseLengthMM/);
});

test('a 0.1 mm end cap blocks the specified passage after exact STEP reimport', () => {
  const doc = loadDoc('enclosure-ref-v1.bcad');
  const pcb = doc.instances!.find(i => i.id === 'pcb_asm')!;
  const leaf = pcb.doc.instances!.find(i => i.name === 'RefBoard_PCB')!;
  const node = leaf.doc.nodes.find(n => n.kind === 'import')!;
  const through = importStep(node.step);
  const cylinder = (radius: number, height: number) => evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [4, 4], radius },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height },
    ],
  }).outputs[0].brep;
  node.step = exportStep(booleanAnalytic(through, cylinder(1.62, 0.1), 'union'));
  const probe = cylinder(1.5, 1.6);
  assert.equal(booleanAnalytic(through, probe, 'intersection').bodies.length, 0);
  const cap = booleanAnalytic(importStep(node.step), probe, 'intersection');
  const capVolume = brepMassProperties(cap, 1).volume;
  assert.ok(Math.abs(capVolume - Math.PI * 1.5 ** 2 * 0.1) < 1e-8);

  const spec = loadFitSpec('enclosure-fit-passage.fit.json');
  const evaluated = evaluateStepAssemblyBodies(doc);
  const check = (mountingHoles: typeof spec.mountingHoles) =>
    checkPcbEnclosureFit(doc, evaluated, { ...spec, mountingHoles }, loadManifest());
  const blocked = check(spec.mountingHoles);
  assert.equal(blocked.fitLabel, 'FIT FAIL');
  assert.equal(blocked.summary.holesPass, 4);
  assert.equal(blocked.connectorPorts[0].status, 'pass');
  const mh1 = blocked.mountingHoles[0];
  assert.deepEqual(mh1.pcbCenterMM, [51, 34]);
  assert.ok(Math.abs(mh1.pcbDiameterMM! - 3.2) < 1e-6);
  assert.equal(mh1.passage.status, 'fail');
  assert.ok(Math.abs(mh1.passage.overlapVolumeMM3 - capVolume) < 1e-8);
  assert.deepEqual(blocked.mountingHoles.slice(1).map(h => h.passage.status), ['pass', 'pass', 'pass']);

  // Moving only MH1's probe into the open MH2 bore must not clear MH1.
  const redirected = check(spec.mountingHoles.map((h, i) => i ? h : {
    ...h, passage: { ...h.passage!, centerBoardMM: [46, 4] },
  }));
  assert.equal(redirected.summary.holesPass, 4);
  assert.deepEqual(redirected.mountingHoles[0].pcbCenterMM, [51, 34]);
  assert.equal(redirected.fitStatus, 'untested');
  assert.equal(redirected.mountingHoles[0].passage.status, 'untested');
  assert.deepEqual(redirected.mountingHoles.slice(1).map(h => h.passage.status), ['pass', 'pass', 'pass']);

  const meshBodies = new Map(evaluated.instanceBodies);
  meshBodies.set(pcb.id, meshBodies.get(pcb.id)!.map(body => ({
    ...body, volumeBasis: { method: 'tessellated', bound: 0.1 }, areaBasis: 'display mesh',
  })));
  const unresolved = checkPcbEnclosureFit(doc, { ...evaluated, instanceBodies: meshBodies }, spec, loadManifest());
  assert.equal(unresolved.fitStatus, 'untested');
  assert.equal(unresolved.mountingHoles[0].passage.status, 'untested');

  // A truncated envelope would miss the entire cap.
  const partial = check(spec.mountingHoles.map((h, i) => i ? h : {
    ...h, passage: { ...h.passage!, zSpanBoardMM: [0.1, 1.6] },
  }));
  assert.equal(partial.fitStatus, 'untested');
  assert.equal(partial.mountingHoles[0].passage.status, 'untested');

  // Legacy and mixed specifications must qualify a successful result.
  const legacy = loadFitSpec('enclosure-fit-nominal.fit.json');
  for (const holes of [legacy.mountingHoles, spec.mountingHoles.map((h, i) => i === 0 ? { ...h, passage: undefined } : h)]) {
    const limited = check(holes);
    assert.equal(limited.fitLabel, 'ALIGNMENT AND CLEARANCE PASS');
    assert.equal(limited.mountingHoles[0].passage.status, 'not-requested');
  }
});

test('PCB enclosure fit distinguishes buried solid, crossing, flush and cavity after native reopen', async () => {
  const seed = loadDoc('enclosure-ref-v1.bcad');
  const spec = loadFitSpec('enclosure-fit-passage.fit.json');
  const manifest = loadManifest();
  const probe: StudioDoc = {
    format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {},
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [2, 2] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 1 },
    ],
    outputs: { b1: { node: 1, side: 'solid' } }, nextId: 2,
  };

  for (const [z, status, gap, label] of [
    [0.5, 'overlap', 0.5, 'FIT FAIL'],
    [1.5, 'overlap', 0, 'FIT FAIL'],
    [2, 'touching', 0, 'FIT PASS'],
    [2.25, 'clear', 0.25, 'FIT PASS'],
  ] as const) {
    const doc: StudioDoc = {
      ...seed, instances: [...seed.instances!, {
        id: 'fit_probe', name: 'Fit Probe', doc: probe, position: [20, 20, z], rotation: [0, 0, 0],
      }],
    };
    const reopened = await readStudioWorkingCopy(encodeStudioFile(doc));
    assert.ok(!('error' in reopened));
    const floorIntersection = 4 * Math.max(0, Math.min(2, z + 1) - Math.max(0, z));
    for (const input of [doc, reopened.doc]) {
      const before = structuredClone(input);
      const report = checkPcbEnclosureFit(input, evaluateStepAssemblyBodies(input), spec, manifest);
      const pair = report.assemblyPairs.find(row => row.aPath === 'fit_probe' && row.bPath === 'enc_base');
      assert.ok(pair);
      assert.equal(pair.status, status, `probe Z=${z}: ${pair.reason}`);
      assert.ok(Math.abs(pair.overlapVolumeMM3! - floorIntersection) < 1e-8);
      assert.ok(Math.abs(pair.meshClearanceMM - gap) < 1e-5);
      assert.equal(report.fitLabel, label);
      assert.equal(report.summary.holesPass, 4);
      assert.deepEqual(input, before);
    }
  }
});
