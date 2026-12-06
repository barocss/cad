import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const benchDir = resolve(import.meta.dirname);
let tmpOut;
let scenariosMod;
let runnerMod;
let reportMod;
let cliMod;
let liveMod;
let cad;

before(async () => {
  tmpOut = mkdtempSync(join(tmpdir(), 'cad-ai-eval-test-'));
  await build({
    entryPoints: {
      scenarios: join(benchDir, 'scenarios.ts'),
      runner: join(benchDir, 'runner.ts'),
      report: join(benchDir, 'report.ts'),
      cli: join(benchDir, 'cli.ts'),
      live: join(benchDir, 'live.ts'),
      doc: resolve(benchDir, '../../packages/barocss-cad-model/src/engine/doc.ts'),
      evaluate: resolve(benchDir, '../../packages/barocss-cad-model/src/engine/evaluate.ts'),
      tools: resolve(benchDir, '../../packages/barocss-cad-model/src/chat/tools.ts'),
      container: resolve(benchDir, '../../packages/barocss-cad-model/src/engine/container.ts'),
    },
    outdir: tmpOut,
    bundle: true,
    splitting: true,
    chunkNames: 'chunks/[name]-[hash]',
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outExtension: { '.js': '.mjs' },
    logLevel: 'warning',
  });
  scenariosMod = await import(pathToFileURL(join(tmpOut, 'scenarios.mjs')).href);
  runnerMod = await import(pathToFileURL(join(tmpOut, 'runner.mjs')).href);
  reportMod = await import(pathToFileURL(join(tmpOut, 'report.mjs')).href);
  cliMod = await import(pathToFileURL(join(tmpOut, 'cli.mjs')).href);
  liveMod = await import(pathToFileURL(join(tmpOut, 'live.mjs')).href);
  cad = Object.assign({}, ...await Promise.all(['doc', 'evaluate', 'tools', 'container']
    .map(name => import(pathToFileURL(join(tmpOut, name + '.mjs')).href))));
});

after(() => {
  if (tmpOut) rmSync(tmpOut, { recursive: true, force: true });
});

describe('AI Product Benchmark (Issue #932)', () => {
  it('defines exactly 20 unique frozen scenarios (10 mechanical + 10 robotics)', () => {
    const scenarios = scenariosMod.SCENARIOS;
    assert.equal(scenarios.length, 20);

    const ids = scenarios.map(s => s.id);
    assert.equal(new Set(ids).size, 20, 'scenario IDs must be unique');

    const mechanical = scenarios.filter(s => s.category === 'mechanical');
    const robotics = scenarios.filter(s => s.category === 'robotics');
    assert.equal(mechanical.length, 10);
    assert.equal(robotics.length, 10);

    assert.deepEqual(
      mechanical.map(s => s.id),
      ['M01', 'M02', 'M03', 'M04', 'M05', 'M06', 'M07', 'M08', 'M09', 'M10'],
    );
    assert.deepEqual(
      robotics.map(s => s.id),
      ['R01', 'R02', 'R03', 'R04', 'R05', 'R06', 'R07', 'R08', 'R09', 'R10'],
    );

    for (const s of scenarios) {
      assert.ok(s.title.length > 5, `${s.id} missing title`);
      assert.ok(s.turns.length >= 1, `${s.id} must have at least 1 turn`);
      for (const turn of s.turns) {
        assert.ok(turn.prompt.length > 20, `${s.id} turn prompt too short`);
        assert.ok(turn.steps.length >= 1, `${s.id} turn must have replay steps`);
      }
    }
  });

  it('tracks real kernel refusal and multi-turn self-repair on M09', async () => {
    const report = await runnerMod.runBenchmark({
      mode: 'replay',
      scenarioIds: ['M09'],
    });
    assert.equal(report.scenarios.length, 1);
    const m09 = report.scenarios[0];
    assert.equal(m09.id, 'M09');
    assert.equal(m09.passed, true);
    assert.equal(m09.encounteredRefusal, true);
    assert.equal(m09.recoveredFromRefusal, true);
    assert.equal(m09.firstPassSuccess, false);
    assert.equal(m09.turns, 2);
    assert.equal(report.kpis.refusalCount, 1);
    assert.equal(report.kpis.recoveredFromRefusalCount, 1);
    assert.equal(report.kpis.multiTurnRecoveryRate, 1);
  });

  it('executes replay mode end-to-end across core exports, proposals, URDF, and physics stability', async () => {
    const report = await runnerMod.runBenchmark({
      mode: 'replay',
      scenarioIds: ['M01', 'M07', 'M08', 'M09', 'R01', 'R06', 'R08', 'R10'],
    });

    assert.equal(report.kpis.totalScenarios, 8);
    assert.equal(report.kpis.passedCount, 8, JSON.stringify(report.scenarios.filter(s => !s.passed), null, 2));
    assert.equal(report.kpis.passRate, 1);
    assert.equal(report.kpis.firstPassSuccessCount, 7);
    assert.equal(report.kpis.recoveredFromRefusalCount, 1);
    assert.equal(report.kpis.exportCompletionRate, 1);
    assert.equal(report.kpis.wvdsReadyCount, 8);
    assert.ok(report.kpis.medianTtfeMs !== null && report.kpis.medianTtfeMs >= 0);

    const byId = new Map(report.scenarios.map(s => [s.id, s]));
    assert.equal(byId.get('M01').describeCalls, 1);
    assert.deepEqual(
      byId.get('M07').artifacts.map(a => [a.kind, a.valid]),
      [['step', true], ['3mf', true]],
    );
    assert.deepEqual(
      byId.get('R06').artifacts.map(a => [a.kind, a.valid]),
      [['urdf', true]],
    );
    assert.deepEqual(
      byId.get('R10').artifacts.map(a => [a.kind, a.valid]),
      [['stability', true]],
    );
  });

  it('rejects unseated, misplaced, and unbound R04 fingers before and after a native reopen', async () => {
    const scenario = scenariosMod.SCENARIOS.find(s => s.id === 'R04');
    const replay = await runnerMod.runScenario(scenario, { mode: 'replay' });
    assert.equal(replay.passed, true, JSON.stringify(replay.checks));

    const evaluate = async doc => cad.evaluatePart(doc, 1);
    let state = { doc: cad.emptyDoc(), bodies: [], turnBase: cad.emptyDoc(), turns: [] };
    for (const step of scenario.turns[0].steps) {
      const outcome = await cad.dispatchTool(state, step.tool, step.args, evaluate);
      assert.equal(outcome.isError, false, outcome.content);
      state = outcome.state;
    }
    const doc = state.doc;
    const moved = (left, right) => ({
      ...doc, mates: [],
      instances: doc.instances.map(inst => inst.id === 'p1' ? inst : {
        ...inst, position: inst.id === 'p2' ? left : right,
      }),
    });
    const noMountMates = {
      ...doc, mates: doc.mates.filter(mate => mate.kind !== 'coincident'),
    };
    const reversedMateRefs = {
      ...doc, mates: doc.mates.map(mate => mate.kind === 'coincident' ? { ...mate, a: mate.b, b: mate.a } : mate),
    };
    const shortFingers = (leftH, rightH) => ({
      ...doc,
      instances: doc.instances.map(inst => {
        if (inst.id !== 'p2' && inst.id !== 'p3') return inst;
        const h = inst.id === 'p2' ? leftH : rightH;
        return {
          ...inst,
          doc: {
            ...inst.doc,
            nodes: inst.doc.nodes.map(n => n.kind === 'extrude' ? { ...n, height: h } : n),
          },
        };
      }),
    });
    const controls = [
      ['floating 2 mm', moved([15, 5, 14], [55, 5, 14]), false, ['left-seat', 'right-seat'], ['jaw-gap-30mm', 'no-interference', 'left-height', 'right-height']],
      ['stock', doc, true, [], ['left-seat', 'right-seat', 'left-footprint', 'right-footprint', 'left-height', 'right-height', 'left-mate', 'right-mate']],
      ['reversed mate endpoints', reversedMateRefs, true, [], ['left-mate', 'right-mate', 'left-height', 'right-height']],
      ['only right lifted 2 mm', moved([15, 5, 12], [55, 5, 14]), false, ['right-seat'], ['left-seat', 'jaw-gap-30mm', 'left-height', 'right-height']],
      ['both shifted +1 mm in Y', moved([15, 6, 12], [55, 6, 12]), false, ['left-footprint', 'right-footprint'], ['jaw-gap-30mm', 'left-seat', 'right-seat', 'left-height', 'right-height']],
      ['matching geometry but missing mounts', noMountMates, false, ['left-mate', 'right-mate'], ['left-seat', 'right-seat', 'left-height', 'right-height']],
      ['right jaw gap 31 mm', moved([15, 5, 12], [56, 5, 12]), false, ['jaw-gap-30mm', 'right-footprint'], ['left-footprint', 'left-height', 'right-height']],
      ['both fingers short 40 mm', shortFingers(40, 40), false, ['left-height', 'right-height'], ['left-seat', 'right-seat', 'left-mate', 'right-mate', 'jaw-gap-30mm', 'no-interference']],
      ['only right finger short 40 mm', shortFingers(50, 40), false, ['right-height'], ['left-height', 'left-seat', 'right-seat', 'left-mate', 'right-mate', 'jaw-gap-30mm', 'no-interference']],
    ];
    for (const [label, fixture, pass, failed, passed] of controls) {
      const reopened = await cad.readStudioWorkingCopy(cad.encodeStudioFile(fixture));
      assert.ok('doc' in reopened, reopened.error);
      for (const [phase, candidate] of [['authored', fixture], ['reopened', reopened.doc]]) {
        cad.forgetSnapshots();
        cad.forgetPlacedOutputs();
        const result = await scenario.verify({ doc: candidate, bodies: [], evaluate, produceArtifacts: false });
        assert.equal(result.specPass, pass, label + ' (' + phase + '): ' + JSON.stringify(result.checks));
        const byId = new Map(result.checks.map(check => [check.id, check]));
        for (const id of failed) assert.equal(byId.get(id)?.pass, false, label + ': ' + id);
        for (const id of passed) assert.equal(byId.get(id)?.pass, true, label + ': ' + id);
      }
    }
  });

  it('rejects R09 phase-rotated bolt circle and validates OmniCAD 6-hole PCD 120 phase control (#792)', async () => {
    const pcd60 = phaseDeg => Array.from({ length: 6 }, (_, i) => {
      const a = ((phaseDeg + i * 60) * Math.PI) / 180;
      return [60 * Math.cos(a), 60 * Math.sin(a)];
    });
    const deg0 = scenariosMod.compareBoltCenterSet(pcd60(0), pcd60(0), 0.05);
    const deg60 = scenariosMod.compareBoltCenterSet(pcd60(60), pcd60(0), 0.05);
    const deg30 = scenariosMod.compareBoltCenterSet(pcd60(30), pcd60(0), 0.05);
    assert.equal(deg0.pass, true);
    assert.equal(deg60.pass, true);
    assert.equal(deg30.pass, false);
    assert.ok(Math.abs(deg30.maxNearestDisplacementMm - 31.0582854) < 1e-4, `got ${deg30.maxNearestDisplacementMm}`);

    const r09 = scenariosMod.SCENARIOS.find(s => s.id === 'R09');
    const replay = await runnerMod.runScenario(r09, { mode: 'replay' });
    assert.equal(replay.passed, true, JSON.stringify(replay.checks));
    assert.equal(replay.checks.find(c => c.id === 'bolt-circle-centers')?.pass, true);

    // Phase-rotate the R09 4-bolt circle from 45° to 0° (starts at (75, 45) instead of (66.2132, 66.2132)).
    const evaluate = async doc => cad.evaluatePart(doc, 1);
    let state = { doc: cad.emptyDoc(), bodies: [], turnBase: cad.emptyDoc(), turns: [] };
    const trace = [];
    for (const step of r09.turns[0].steps) {
      const args = step.args?.command === 'hole' && step.args?.values?.pat === 'circle'
        ? { ...step.args, values: { ...step.args.values, x: 75, y: 45 } }
        : step.args;
      const out = await cad.dispatchTool(state, step.tool, args, evaluate);
      assert.equal(out.isError, false, out.content);
      state = out.state;
      trace.push({ tool: step.tool, action: args.action, isError: false, content: out.content });
    }
    const reopened = await cad.readStudioWorkingCopy(cad.encodeStudioFile(state.doc));
    assert.ok('doc' in reopened, reopened.error);
    for (const candidate of [state.doc, reopened.doc]) {
      const ev = await evaluate(candidate);
      assert.equal(ev.ok, true);
      const res = await r09.verify({ doc: candidate, bodies: ev.bodies, evaluate, toolTrace: trace, produceArtifacts: true });
      assert.equal(res.specPass, false);
      const byId = new Map(res.checks.map(c => [c.id, c]));
      assert.equal(byId.get('bolt-circle-4x')?.pass, true);
      assert.equal(byId.get('bolt-circle-centers')?.pass, false);
    }
  });

  it('verifies R10 feasible X=180 mm clearance and isolates X=165 mm interference control before & after reopen (#792)', async () => {
    const r10 = scenariosMod.SCENARIOS.find(s => s.id === 'R10');
    const replay = await runnerMod.runScenario(r10, { mode: 'replay' });
    assert.equal(replay.passed, true, JSON.stringify(replay.checks));
    assert.equal(replay.checks.find(c => c.id === 'battery-mast-clearance')?.pass, true);

    const evaluate = async doc => cad.evaluatePart(doc, 1);
    let state = { doc: cad.emptyDoc(), bodies: [], turnBase: cad.emptyDoc(), turns: [] };
    for (const step of r10.turns[0].steps) {
      const isMastX = step.tool === 'assembly' && step.args?.action === 'add_mate' && step.args?.kind === 'distance'
        && step.args?.b?.part === 'p3' && step.args?.distance === 180;
      const args = isMastX ? { ...step.args, distance: 165 } : step.args;
      const out = await cad.dispatchTool(state, step.tool, args, evaluate);
      assert.equal(out.isError, false, out.content);
      state = out.state;
    }
    const reopened = await cad.readStudioWorkingCopy(cad.encodeStudioFile(state.doc));
    assert.ok('doc' in reopened, reopened.error);
    for (const candidate of [state.doc, reopened.doc]) {
      cad.forgetSnapshots();
      cad.forgetPlacedOutputs();
      const res = await r10.verify({ doc: candidate, bodies: [], evaluate, produceArtifacts: true });
      assert.equal(res.specPass, false);
      const byId = new Map(res.checks.map(c => [c.id, c]));
      assert.equal(byId.get('battery-placement')?.pass, true);
      assert.equal(byId.get('mast-placement')?.pass, false);
      assert.equal(byId.get('battery-mast-clearance')?.pass, false);
      assert.equal(byId.get('no-interference')?.pass, false);
      assert.equal(byId.get('physics-stability')?.pass, true);
    }
  });

  it('generates valid JSON and Markdown benchmark reports with expected schema', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'cad-ai-eval-report-'));
    try {
      const code = await cliMod.benchmarkMain(
        ['--mode', 'replay', '--scenario', 'M01,M09,R01', '--out', outDir, '--prefix', 'test-run'],
        outDir,
      );
      assert.equal(code, 0);

      const jsonPath = join(outDir, 'test-run.json');
      const mdPath = join(outDir, 'test-run.md');
      assert.ok(existsSync(jsonPath));
      assert.ok(existsSync(mdPath));

      const parsed = JSON.parse(readFileSync(jsonPath, 'utf8'));
      assert.equal(parsed.metadata.benchmarkVersion, '1.1.0');
      assert.equal(parsed.metadata.toolContractVersion, 'barocss-cad-tools-v2');
      assert.equal(parsed.metadata.mode, 'replay');
      assert.equal(parsed.kpis.totalScenarios, 3);
      assert.equal(parsed.kpis.passedCount, 3);
      assert.equal(parsed.kpis.refusalCount, 1);
      assert.equal(parsed.kpis.recoveredFromRefusalCount, 1);
      assert.equal(parsed.scenarios.length, 3);

      const md = readFileSync(mdPath, 'utf8');
      assert.ok(md.includes('# AI Product Benchmark Report (Issue #932)'));
      assert.ok(md.includes('## Aggregate KPIs'));
      assert.ok(md.includes('## Per-Scenario Results'));
      assert.ok(md.includes('| M01 |'));
      assert.ok(md.includes('| M09 |'));
      assert.ok(md.includes('| R01 |'));

      // Verify helper formatters match written outputs
      assert.equal(typeof reportMod.formatMarkdownReport(parsed), 'string');
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it('fails cleanly on invalid CLI flags or missing live API keys', async () => {
    const badMode = await cliMod.benchmarkMain(['--mode', 'invalid', '--no-write'], tmpOut);
    assert.equal(badMode, 2);

    const badScenario = await cliMod.benchmarkMain(['--mode', 'replay', '--scenario', 'NOPE', '--no-write'], tmpOut);
    assert.equal(badScenario, 2);

    const prevKey = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      assert.throws(() => liveMod.resolveApiKey('anthropic'), /Missing API key/);
    } finally {
      if (prevKey !== undefined) process.env.ANTHROPIC_API_KEY = prevKey;
    }
  });
});
