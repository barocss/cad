import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  computeNonBackgroundRatio,
  decodePngToRgba,
  hexToRgb,
  parseCliArgs,
} from './barocad-gpu-verify.mjs';

const SCRIPT_PATH = resolve(fileURLToPath(new URL('./barocad-gpu-verify.mjs', import.meta.url)));

const SIMPLE_MODEL = `
param w = 40 [20..80]
param d = 30 [15..60]
param h = 12 [6..24]
material alloy base="#cbd5e1" metalness=0.88 roughness=0.22
material accent base="#2563eb" metalness=0.14 roughness=0.24 clearcoat=0.4
part base_plate material=alloy:
  box plate size=[w, d, h]
part top_boss material=accent:
  cylinder pin r=6 h=10 at=[0, 0, h/2 + 5]
check w > d
`.trim();

describe('barocad-gpu-verify CLI & CPU fallback', () => {
  it('parses defaults and explicit CLI flags', () => {
    const def = parseCliArgs(['part.barocad']);
    assert.equal(def.input, 'part.barocad');
    assert.deepEqual(def.views, ['iso', 'front', 'right', 'top']);
    assert.equal(def.width, 800);
    assert.equal(def.height, 600);
    assert.equal(def.backend, 'auto');
    assert.equal(def.json, false);

    const custom = parseCliArgs([
      'car.barocad',
      '--out', '/tmp/out',
      '--views', 'iso,top,front,iso',
      '--size', '640x480',
      '--backend', 'cpu',
      '--json',
    ]);
    assert.equal(custom.input, 'car.barocad');
    assert.equal(custom.out, '/tmp/out');
    assert.deepEqual(custom.views, ['iso', 'top', 'front']);
    assert.equal(custom.width, 640);
    assert.equal(custom.height, 480);
    assert.equal(custom.backend, 'cpu');
    assert.equal(custom.json, true);
  });

  it('rejects invalid CLI options, sizes, views, and backends', () => {
    assert.throws(() => parseCliArgs([]), /Missing required/);
    assert.throws(() => parseCliArgs(['a.barocad', '--bogus']), /Unknown option/);
    assert.throws(() => parseCliArgs(['a.barocad', '--size', '10x10']), /Invalid --size/);
    assert.throws(() => parseCliArgs(['a.barocad', '--size', 'wide']), /Invalid --size/);
    assert.throws(() => parseCliArgs(['a.barocad', '--views', 'diagonal']), /Unknown view/);
    assert.throws(() => parseCliArgs(['a.barocad', '--backend', 'vulkan']), /Invalid --backend/);
    assert.throws(() => parseCliArgs(['a.barocad', 'b.barocad']), /extra positional/);
  });

  it('computes hex RGB conversion and non-background pixel ratio accurately', () => {
    assert.deepEqual(hexToRgb('#0f172a'), [15, 23, 42]);
    assert.deepEqual(hexToRgb('#fff'), [255, 255, 255]);
    const rgba = new Uint8ClampedArray([
      255, 255, 255, 255,
      255, 255, 255, 255,
      10, 20, 30, 255,
      250, 250, 250, 255,
    ]);
    assert.equal(computeNonBackgroundRatio(rgba, [255, 255, 255], 8), 0.25);
  });

  it('generates deterministic CPU-fallback 4-view PNGs, contact sheet, and JSON report', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-gpu-verify-test-'));
    try {
      const inputPath = join(tmp, 'fixture.barocad');
      const outDir = join(tmp, 'out');
      writeFileSync(inputPath, SIMPLE_MODEL, 'utf8');

      const stdout = execFileSync(
        process.execPath,
        [SCRIPT_PATH, inputPath, '--out', outDir, '--views', 'iso,front,right,top', '--size', '320x240', '--backend', 'cpu', '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      );

      const report = JSON.parse(stdout.trim());
      assert.equal(report.ok, true, `Expected ok=true, errors=${JSON.stringify(report.errors)}`);
      assert.equal(report.backend, 'cpu-fallback');
      assert.equal(report.bodyCount, 2);
      assert.equal(report.manifoldOk, true);
      assert.equal(typeof report.compileMs, 'number');
      assert.equal(typeof report.renderMs, 'number');
      assert.equal(typeof report.roundTripVolRelErr, 'number');
      assert.ok(report.roundTripVolRelErr < 1e-4, `Expected tight round-trip err, got ${report.roundTripVolRelErr}`);
      assert.equal(report.interferenceCount, 0);
      assert.equal(report.totalInterferenceVolumeMm3, 0);
      assert.equal(report.views.length, 4);
      assert.ok(report.contactSheetPath && existsSync(report.contactSheetPath));

      for (const view of report.views) {
        assert.ok(existsSync(view.path), `Missing view PNG: ${view.path}`);
        assert.ok(view.nonBackgroundRatio > 0.05, `Expected non-blank view ${view.name}, got ${view.nonBackgroundRatio}`);
        const decoded = decodePngToRgba(readFileSync(view.path));
        assert.ok(decoded.width >= 64 && decoded.height >= 64);
      }

      const savedReport = JSON.parse(readFileSync(join(outDir, 'report.json'), 'utf8'));
      assert.equal(savedReport.ok, true);
      assert.equal(savedReport.backend, 'cpu-fallback');
      assert.equal(savedReport.views.length, 4);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('emits backend="none" on compile failure even with --backend cpu', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-gpu-verify-fail-'));
    try {
      const inputPath = join(tmp, 'broken.barocad');
      const outDir = join(tmp, 'out');
      writeFileSync(inputPath, 'box broken size=[10, 10]', 'utf8');
      let stderr = '';
      let stdout = '';
      let exitCode = 0;
      try {
        stdout = execFileSync(
          process.execPath,
          [SCRIPT_PATH, inputPath, '--out', outDir, '--backend', 'cpu', '--json'],
          { encoding: 'utf8', timeout: 60_000 },
        );
      } catch (err) {
        exitCode = err.status ?? 1;
        stdout = String(err.stdout ?? '');
        stderr = String(err.stderr ?? '');
      }
      assert.equal(exitCode, 1, `Expected exit 1 on compile failure, stderr=${stderr}`);
      const report = JSON.parse(stdout.trim());
      assert.equal(report.ok, false);
      assert.equal(report.backend, 'none');
      assert.equal(report.renderMs, 0);
      assert.ok(report.errors.length > 0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('fails clearly on explicit invalid CHROME or PW_DIR override instead of falling back', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-gpu-verify-override-'));
    try {
      const inputPath = join(tmp, 'fixture.barocad');
      const outDir = join(tmp, 'out');
      writeFileSync(inputPath, SIMPLE_MODEL, 'utf8');

      for (const [envKey, envVal, pattern] of [
        ['CHROME', join(tmp, 'missing-chrome'), /Explicit CHROME override not found/],
        ['PW_DIR', join(tmp, 'missing-pw-dir'), /Explicit PW_DIR override/],
      ]) {
        let stderr = '';
        let status = 0;
        try {
          execFileSync(
            process.execPath,
            [SCRIPT_PATH, inputPath, '--out', outDir, '--backend', 'auto', '--json'],
            {
              encoding: 'utf8',
              timeout: 60_000,
              env: { ...process.env, [envKey]: envVal },
            },
          );
        } catch (err) {
          status = err.status ?? 1;
          stderr = String(err.stderr ?? '');
        }
        assert.notEqual(status, 0, `Expected non-zero exit for invalid ${envKey}`);
        assert.match(stderr, pattern);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
