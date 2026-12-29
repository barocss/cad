import assert from 'node:assert/strict';
import test from 'node:test';
import {
  auditAssemblyStructure,
  parseAuditAllowlistJson,
} from '../src/analysis/assemblyStructureAudit';
import { emptyDoc, rectanglePart, type PartInstance, type StudioDoc } from '../src/engine/doc';

function makeBoxPart(w = 20, d = 20, h = 10): StudioDoc {
  return rectanglePart(w, d, h);
}

function makeInst(
  id: string,
  name: string,
  pos: [number, number, number],
  opts: Partial<PartInstance> = {},
): PartInstance {
  return {
    id,
    name,
    doc: opts.doc ?? makeBoxPart(20, 20, 10),
    position: pos,
    rotation: opts.rotation ?? [0, 0, 0],
    ...opts,
  };
}

test('auditAssemblyStructure: planted duplicate instance + placeholder name fails gate, allowlist suppresses cleanly, and fixing both passes with explicit notChecked', () => {
  const bracketDoc = makeBoxPart(30, 20, 10);
  const doc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      makeInst('base_frame', 'BaseFrame', [0, 0, 0], { doc: makeBoxPart(80, 60, 10), grounded: true }),
      makeInst('bracket_a', 'MotorBracket', [25, 0, 10], { doc: bracketDoc }),
      makeInst('bracket_dup', 'Part 1', [25.1, 0, 10], { doc: bracketDoc }),
    ],
    mates: [
      { id: 'm1', kind: 'fastened', a: { part: 'base_frame', face: 'n1.top' }, b: { part: 'bracket_a', face: 'n1.bottom' } },
      { id: 'm2', kind: 'fastened', a: { part: 'base_frame', face: 'n1.top' }, b: { part: 'bracket_dup', face: 'n1.bottom' } },
    ],
  };

  const beforeJson = JSON.stringify(doc);

  // 1. Default gate (failOnSeverity = 'error'): duplicate_instance (error) + placeholder_name (warning) both reported, gate fails.
  const report = auditAssemblyStructure(doc);
  assert.equal(JSON.stringify(doc), beforeJson, 'audit must be strictly read-only and never mutate doc');
  assert.equal(report.schema, 'barocss-assembly-structure-audit');
  assert.equal(report.readOnly, true);
  assert.equal(report.passed, false);
  assert.equal(report.exitCode, 1);
  assert.equal(report.failOnSeverity, 'error');

  const dupFinding = report.findings.find(f => f.rule === 'duplicate_instance');
  const nameFinding = report.findings.find(f => f.rule === 'placeholder_name');
  assert.ok(dupFinding, 'expected duplicate_instance finding');
  assert.equal(dupFinding.severity, 'error');
  assert.deepEqual(dupFinding.targets, ['bracket_a', 'bracket_dup']);
  assert.ok(typeof dupFinding.evidence.posDeltaMm === 'number' && dupFinding.evidence.posDeltaMm <= 0.5);
  assert.equal(dupFinding.evidence.rotDeltaDeg, 0);

  assert.ok(nameFinding, 'expected placeholder_name finding');
  assert.equal(nameFinding.severity, 'warning');
  assert.deepEqual(nameFinding.targets, ['bracket_dup']);
  assert.equal(nameFinding.evidence.name, 'Part 1');
  assert.equal(nameFinding.evidence.matchedPattern, 'default_part_number');

  // Explicit notChecked axes prevent silent pass on kinematic/dynamic/tolerance checks.
  const notCheckedAxes = new Set(report.notChecked.map(n => n.axis));
  assert.ok(notCheckedAxes.has('reachability'));
  assert.ok(notCheckedAxes.has('dynamic_collision'));
  assert.ok(notCheckedAxes.has('cycle_time'));
  assert.ok(notCheckedAxes.has('tolerance_stackup'));

  // 2. Allowlist suppresses the intended duplicate: visible in suppressedFindings, gate passes under default 'error' threshold.
  const suppressed = auditAssemblyStructure(doc, {
    allowlist: [
      {
        rule: 'duplicate_instance',
        targets: ['bracket_dup', 'bracket_a'],
        reason: 'Intentional dual-shell reference overlay for assembly comparison',
      },
    ],
  });
  assert.equal(suppressed.passed, true);
  assert.equal(suppressed.exitCode, 0);
  assert.equal(suppressed.summary.suppressedCount, 1);
  assert.equal(suppressed.suppressedFindings.length, 1);
  assert.equal(suppressed.suppressedFindings[0].suppressed, true);
  assert.equal(
    suppressed.suppressedFindings[0].suppressionReason,
    'Intentional dual-shell reference overlay for assembly comparison',
  );
  // Placeholder warning still active and blocks if failOnSeverity='warning'
  const warnGate = auditAssemblyStructure(doc, {
    failOnSeverity: 'warning',
    allowlist: [{ findingId: dupFinding.id, reason: 'Approved duplicate' }],
  });
  assert.equal(warnGate.passed, false);
  assert.equal(warnGate.exitCode, 1);
  assert.equal(warnGate.summary.blockingCount, 1);

  // 3. Fix both structural issues (remove duplicate + rename) -> 0 findings, passed: true, exitCode: 0!
  const fixedDoc: StudioDoc = {
    ...doc,
    instances: [
      doc.instances![0],
      doc.instances![1],
      makeInst('bracket_b', 'RearSupportBracket', [-25, 0, 10], { doc: bracketDoc }),
    ],
    mates: [
      doc.mates![0],
      { id: 'm2', kind: 'fastened', a: { part: 'base_frame', face: 'n1.top' }, b: { part: 'bracket_b', face: 'n1.bottom' } },
    ],
  };
  const cleanReport = auditAssemblyStructure(fixedDoc, { failOnSeverity: 'info' });
  assert.equal(cleanReport.passed, true);
  assert.equal(cleanReport.exitCode, 0);
  assert.deepEqual(cleanReport.findings, []);
  assert.equal(cleanReport.summary.findingCount, 0);
  assert.ok(cleanReport.notChecked.length >= 4);
});

test('auditAssemblyStructure: detects origin_abandoned, floating_root_part, overlapping_fixture, ambiguous_motion_name, and gimbal-wrapped duplicate rotations', () => {
  const partA = makeBoxPart(20, 20, 20);
  const fixtureDoc = makeBoxPart(30, 30, 25);

  const doc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      // Grounded base at [0,0,0] — NOT origin-abandoned, NOT floating.
      makeInst('chassis', 'MainChassis', [0, 0, 0], { doc: makeBoxPart(100, 80, 12), grounded: true }),
      // Abandoned unmated ungrounded part left at [0,0,0] -> both origin_abandoned AND floating_root_part.
      makeInst('stray_sensor', 'OpticalSensor', [0, 0, 0], { doc: partA }),
      // Floating root part away from origin -> floating_root_part ONLY (NOT origin_abandoned).
      makeInst('loose_cover', 'TopCover', [60, 0, 20], { doc: makeBoxPart(25, 25, 4) }),
      // Fixture overlapping chassis AABB -> overlapping_fixture (error).
      makeInst('clamp_left', 'LeftClampFixture', [10, 0, 2], { doc: fixtureDoc, grounded: true }),
      // Duplicate with gimbal-equivalent rotation [0, 0, 360] vs [0, 0, 0] -> duplicate_instance!
      makeInst('pin_a', 'DowelPinA', [40, 20, 12], { doc: partA, grounded: true, rotation: [0, 0, 0] }),
      makeInst('pin_b', 'DowelPinB', [40, 20, 12], { doc: partA, grounded: true, rotation: [0, 0, 360] }),
    ],
    robot: {
      version: 1,
      base: 'chassis',
      motions: [
        { name: 'PickAndPlace', path: { waypoints: [{ j1: 0 }] } },
        { name: 'pickandplace', path: { waypoints: [{ j1: 10 }] } },
        { name: 'motion1', path: { waypoints: [{ j1: 20 }] } },
        { name: '   ', path: { waypoints: [{ j1: 30 }] } },
      ],
    },
  };

  const rep = auditAssemblyStructure(doc, { failOnSeverity: 'warning' });
  assert.equal(rep.passed, false);
  assert.equal(rep.exitCode, 1);

  // Origin abandoned: only stray_sensor (not chassis, not loose_cover)
  const originFindings = rep.findings.filter(f => f.rule === 'origin_abandoned');
  assert.deepEqual(originFindings.map(f => f.targets), [['stray_sensor']]);

  // Floating root parts: stray_sensor & loose_cover (not chassis/clamp_left/pin_a/pin_b)
  const floatingTargets = rep.findings.filter(f => f.rule === 'floating_root_part').flatMap(f => f.targets).sort();
  assert.deepEqual(floatingTargets, ['loose_cover', 'stray_sensor']);

  // Overlapping fixture: clamp_left overlaps chassis (and stray_sensor)
  const fixtureFindings = rep.findings.filter(f => f.rule === 'overlapping_fixture');
  assert.ok(fixtureFindings.some(f => f.targets.includes('clamp_left') && f.targets.includes('chassis')));
  assert.equal(fixtureFindings[0].severity, 'error');
  assert.ok((fixtureFindings[0].evidence.aabbOverlapVolumeMm3 as number) > 1000);

  // Gimbal-wrapped duplicate: pin_a & pin_b detected with rotDeltaDeg === 0
  const dup = rep.findings.find(f => f.rule === 'duplicate_instance' && f.targets.includes('pin_a'));
  assert.ok(dup, 'expected gimbal-wrapped 0° vs 360° duplicate detection');
  assert.equal(dup.evidence.rotDeltaDeg, 0);

  // Ambiguous motion names: duplicate PickAndPlace/pickandplace (error), blank name (error), generic motion1 (warning)
  const motionFindings = rep.findings.filter(f => f.rule === 'ambiguous_motion_name');
  assert.ok(motionFindings.some(f => f.severity === 'error' && f.evidence.duplicateName === 'PickAndPlace'));
  assert.ok(motionFindings.some(f => f.severity === 'error' && f.evidence.reason === 'blank_name'));
  assert.ok(motionFindings.some(f => f.severity === 'warning' && f.evidence.reason === 'generic_name'));
});

test('parseAuditAllowlistJson validates array and object forms and rejects invalid schemas', () => {
  const fromArr = parseAuditAllowlistJson([
    { rule: 'duplicate_instance', targets: ['a', 'b'], reason: 'Intentional mirror twin' },
  ]);
  assert.equal(fromArr.length, 1);
  assert.equal(fromArr[0].rule, 'duplicate_instance');

  const fromObj = parseAuditAllowlistJson({
    allowlist: [{ findingId: 'placeholder_name:p1', reason: 'Legacy imported block' }],
  });
  assert.equal(fromObj.length, 1);
  assert.equal(fromObj[0].findingId, 'placeholder_name:p1');

  assert.throws(() => parseAuditAllowlistJson('not-an-array'));
  assert.throws(() => parseAuditAllowlistJson([{ rule: 'duplicate_instance', reason: '' }]));
  assert.throws(() => parseAuditAllowlistJson([{ rule: 'unknown_rule', reason: 'x' }]));
  assert.throws(() => parseAuditAllowlistJson([{ reason: 'no matcher specified' }]));
});
