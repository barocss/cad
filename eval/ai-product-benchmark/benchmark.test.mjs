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
    const controls = [
      ['floating 2 mm', moved([15, 5, 14], [55, 5, 14]), false, ['left-seat', 'right-seat'], ['jaw-gap-30mm', 'no-interference']],
      ['stock', doc, true, [], ['left-seat', 'right-seat', 'left-footprint', 'right-footprint', 'left-mate', 'right-mate']],
      ['reversed mate endpoints', reversedMateRefs, true, [], ['left-mate', 'right-mate']],
      ['only right lifted 2 mm', moved([15, 5, 12], [55, 5, 14]), false, ['right-seat'], ['left-seat', 'jaw-gap-30mm']],
      ['both shifted +1 mm in Y', moved([15, 6, 12], [55, 6, 12]), false, ['left-footprint', 'right-footprint'], ['jaw-gap-30mm', 'left-seat', 'right-seat']],
      ['matching geometry but missing mounts', noMountMates, false, ['left-mate', 'right-mate'], ['left-seat', 'right-seat']],
      ['right jaw gap 31 mm', moved([15, 5, 12], [56, 5, 12]), false, ['jaw-gap-30mm', 'right-footprint'], ['left-footprint']],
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
