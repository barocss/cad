import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { rectanglePart, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { partBreps } from '@barocss/cad-model/engine/evaluate';
import { encodeStudioFile } from '@barocss/cad-model/engine/container';
import {
  ASSEMBLY_PROBE_STATUSES,
  ASSEMBLY_ROBOT_REFUSAL_CODES,
  createBrepAssemblyRobotToolDeps,
  createEmptyAssemblyRobotState,
  createStudioDocAssemblyRobotSession,
  handleAssemblyRobotTool,
  runCli,
} from '../src/index.ts';

async function runCliCaptured(argv: string[]): Promise<{ code: number; json: Record<string, unknown> }> {
  const chunks: string[] = [];
  const origOut = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    return true;
  }) as typeof process.stdout.write;
  try {
    const code = await runCli(argv);
    return { code, json: JSON.parse(chunks.join('').trim()) as Record<string, unknown> };
  } finally {
    process.stdout.write = origOut;
  }
}

describe('#4965 assembly_check_interference & assembly_joint_reach unbound refusal + 3-state NOT_RUN contract', () => {
  it('refuses unbound assembly_check_interference with ASSEMBLY_GEOMETRY_EVALUATOR_UNBOUND (NOT_RUN) for 0, 1, and >=2 occurrences', () => {
    assert.deepEqual([...ASSEMBLY_PROBE_STATUSES], ['PASS', 'FAIL', 'NOT_RUN']);
    const state = createEmptyAssemblyRobotState();

    // 0 occurrences -> still refuses when geometry evaluator is unbound
    const res0 = handleAssemblyRobotTool('assembly_check_interference', {}, state);
    assert.equal(res0.ok, false);
    if (!res0.ok) {
      assert.equal(res0.refusal.code, ASSEMBLY_ROBOT_REFUSAL_CODES.GEOMETRY_EVALUATOR_UNBOUND);
      assert.equal(res0.refusal.details?.status, 'NOT_RUN');
      assert.equal(res0.refusal.details?.gap, 'cannot_measure');
    }

    // 1 occurrence -> previously returned ok: true with unchecked: [] (false PASS!)
    handleAssemblyRobotTool('assembly_create_occurrence', { path: 'Base:1', partId: 'base', grounded: true }, state);
    const res1 = handleAssemblyRobotTool('assembly_check_interference', {}, state);
    assert.equal(res1.ok, false);
    if (!res1.ok) {
      assert.equal(res1.refusal.code, ASSEMBLY_ROBOT_REFUSAL_CODES.GEOMETRY_EVALUATOR_UNBOUND);
      assert.equal(res1.refusal.details?.status, 'NOT_RUN');
      assert.equal(res1.refusal.details?.occurrenceCount, 1);
    }

    // 2 occurrences -> previously returned ok: true with interferences: []
    handleAssemblyRobotTool('assembly_create_occurrence', { path: 'Arm:1', partId: 'arm', dof: 1 }, state);
    const res2 = handleAssemblyRobotTool('assembly_check_interference', { minClearanceMm: 0.5 }, state);
    assert.equal(res2.ok, false);
    if (!res2.ok) {
      assert.equal(res2.refusal.code, ASSEMBLY_ROBOT_REFUSAL_CODES.GEOMETRY_EVALUATOR_UNBOUND);
      assert.equal(res2.refusal.details?.status, 'NOT_RUN');
      assert.equal(res2.refusal.details?.occurrenceCount, 2);
    }
  });

  it('refuses unbound assembly_joint_reach with ASSEMBLY_KINEMATIC_EVALUATOR_UNBOUND instead of origin-distance reachable:true fallback', () => {
    const state = createEmptyAssemblyRobotState();
    handleAssemblyRobotTool('assembly_create_occurrence', { path: 'Base:1', partId: 'base', grounded: true }, state);

    const unboundReach = handleAssemblyRobotTool('assembly_joint_reach', { target: [5000, 5000, 5000] }, state);
    assert.equal(unboundReach.ok, false);
    if (!unboundReach.ok) {
      assert.equal(unboundReach.refusal.code, ASSEMBLY_ROBOT_REFUSAL_CODES.KINEMATIC_EVALUATOR_UNBOUND);
      assert.equal(unboundReach.refusal.details?.status, 'NOT_RUN');
      assert.equal(unboundReach.refusal.details?.gap, 'cannot_measure');
    }
  });

  it('evaluates real B-Rep solids into PASS / FAIL / NOT_RUN and refuses missing occurrence B-Reps', () => {
    const state = createEmptyAssemblyRobotState();
    handleAssemblyRobotTool(
      'assembly_create_occurrence',
      { path: 'Base:1', partId: 'block', grounded: true, position: [0, 0, 0] },
      state,
    );
    handleAssemblyRobotTool(
      'assembly_create_occurrence',
      { path: 'Arm:1/Tip:1', partId: 'block', dof: 1, position: [10, 0, 0] },
      state,
    );

    // Partial B-Rep map missing a second partId -> refuses with ASSEMBLY_GEOMETRY_EVALUATOR_UNBOUND (NOT_RUN)
    const missingState = createEmptyAssemblyRobotState();
    handleAssemblyRobotTool('assembly_create_occurrence', { path: 'Base:1', partId: 'block', grounded: true }, missingState);
    handleAssemblyRobotTool('assembly_create_occurrence', { path: 'Ghost:1', partId: 'missing_part' }, missingState);
    const boxBrep = (w: number, d: number, h: number) => partBreps(rectanglePart(w, d, h))[0]!.brep;
    const partialDeps = createBrepAssemblyRobotToolDeps({
      partBreps: { block: boxBrep(20, 20, 20) },
    });
    const missingRes = handleAssemblyRobotTool('assembly_check_interference', {}, missingState, partialDeps);
    assert.equal(missingRes.ok, false);
    if (!missingRes.ok) {
      assert.equal(missingRes.refusal.code, ASSEMBLY_ROBOT_REFUSAL_CODES.GEOMETRY_EVALUATOR_UNBOUND);
      assert.equal(missingRes.refusal.details?.status, 'NOT_RUN');
      assert.deepEqual(missingRes.refusal.details?.unboundOccurrences, ['Ghost:1']);
    }

    // Overlapping 20x20x20 boxes shifted by 10 mm -> real boolean overlap FAIL
    const overlapRes = handleAssemblyRobotTool('assembly_check_interference', {}, state, partialDeps);
    assert.equal(overlapRes.ok, true);
    if (overlapRes.ok) {
      assert.equal(overlapRes.data.status, 'FAIL');
      assert.equal(overlapRes.data.gap, 'failed');
      assert.equal((overlapRes.data.interferences as string[]).length, 1);
      assert.ok((overlapRes.data.totalInterferenceVolumeMm3 as number) > 3900);
    }

    // Separated boxes (40 mm apart, 20 mm clearance) -> PASS at minClearanceMm=5, FAIL at minClearanceMm=25
    state.occurrences[1] = { ...state.occurrences[1], position: [40, 0, 0] };
    const clearRes = handleAssemblyRobotTool('assembly_check_interference', { minClearanceMm: 5 }, state, partialDeps);
    assert.equal(clearRes.ok, true);
    if (clearRes.ok) {
      assert.equal(clearRes.data.status, 'PASS');
      assert.deepEqual(clearRes.data.interferences, []);
      assert.equal((clearRes.data.clearances as string[]).length, 1);
    }
    const tightClearanceFail = handleAssemblyRobotTool('assembly_check_interference', { minClearanceMm: 25 }, state, partialDeps);
    assert.equal(tightClearanceFail.ok, true);
    if (tightClearanceFail.ok) {
      assert.equal(tightClearanceFail.data.status, 'FAIL');
      assert.equal((tightClearanceFail.data.interferences as string[]).length, 1);
    }

    // Unchecked pair with 0 interferences -> fixed to 3rd state NOT_RUN (neither PASS nor FAIL)
    const uncheckedDeps = {
      checkInterference: () => ({
        interferences: [],
        clearances: [],
        unchecked: ['Base:1<->Arm:1/Tip:1:boolean-error'],
      }),
    };
    const notRunRes = handleAssemblyRobotTool('assembly_check_interference', {}, state, uncheckedDeps);
    assert.equal(notRunRes.ok, true);
    if (notRunRes.ok) {
      assert.equal(notRunRes.data.status, 'NOT_RUN');
      assert.equal(notRunRes.data.gap, 'cannot_measure');
    }

    // Kinematic reachability with bound B-Rep spans: base half-span 10 + movable link 20 = 30 mm from base center [10,10,10]
    const reachOk = handleAssemblyRobotTool('assembly_joint_reach', { target: [35, 10, 10] }, state, partialDeps);
    assert.equal(reachOk.ok, true);
    if (reachOk.ok) {
      assert.equal(reachOk.data.status, 'PASS');
      assert.equal(reachOk.data.reachable, true);
    }
    const reachTooFar = handleAssemblyRobotTool('assembly_joint_reach', { target: [200, 0, 0] }, state, partialDeps);
    assert.equal(reachTooFar.ok, false);
    if (!reachTooFar.ok) {
      assert.equal(reachTooFar.refusal.code, ASSEMBLY_ROBOT_REFUSAL_CODES.IK_UNREACHABLE);
      assert.equal(reachTooFar.refusal.details?.status, 'FAIL');
    }
  });

  it('wires production CLI `barocss-cad assembly check-interference` to real StudioDoc B-Rep evaluation and refuses unbound invocations', async () => {
    // 1. CLI without <doc.bcad> has no bound evaluator -> exits 1 with ASSEMBLY_GEOMETRY_EVALUATOR_UNBOUND
    const unboundCli = await runCliCaptured(['assembly', 'check-interference']);
    assert.equal(unboundCli.code, 1);
    assert.equal(unboundCli.json.ok, false);
    assert.equal(
      (unboundCli.json.refusal as { code: string }).code,
      ASSEMBLY_ROBOT_REFUSAL_CODES.GEOMETRY_EVALUATOR_UNBOUND,
    );

    // 2. CLI with overlapping & separated .bcad documents runs real B-Rep interference check
    const dir = mkdtempSync(join(tmpdir(), 'barocss-cli-asm-4965-'));
    try {
      const clashDoc: StudioDoc = {
        ...rectanglePart(20, 20, 20),
        instances: [
          {
            id: 'inst1',
            name: 'Clamp',
            doc: rectanglePart(20, 20, 20),
            position: [10, 0, 0],
            rotation: [0, 0, 0],
          },
        ],
      };
      const clearDoc: StudioDoc = {
        ...rectanglePart(20, 20, 20),
        instances: [
          {
            id: 'inst1',
            name: 'Clamp',
            doc: rectanglePart(20, 20, 20),
            position: [45, 0, 0],
            rotation: [0, 0, 0],
          },
        ],
      };
      const session = createStudioDocAssemblyRobotSession(clashDoc);
      assert.equal(session.partBreps.size, 2);

      const clashPath = join(dir, 'clash.bcad');
      const clearPath = join(dir, 'clear.bcad');
      writeFileSync(clashPath, encodeStudioFile(clashDoc));
      writeFileSync(clearPath, encodeStudioFile(clearDoc));

      const clashCli = await runCliCaptured(['assembly', 'check-interference', clashPath]);
      assert.equal(clashCli.code, 1);
      assert.equal(clashCli.json.ok, true);
      assert.equal((clashCli.json.data as { status: string }).status, 'FAIL');

      const clearCli = await runCliCaptured(['assembly', 'check-interference', clearPath, '--strict']);
      assert.equal(clearCli.code, 0);
      assert.equal(clearCli.json.ok, true);
      assert.equal((clearCli.json.data as { status: string }).status, 'PASS');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
