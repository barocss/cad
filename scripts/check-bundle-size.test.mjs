import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');

test('check-bundle-size --check --json passes all gzip budgets including <= 500 KB worker-app KPI', () => {
  const stdout = execFileSync(
    process.execPath,
    [resolve(ROOT, 'scripts/check-bundle-size.mjs'), '--check', '--json'],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
  );
  const report = JSON.parse(stdout);
  assert.equal(report.passed, true);
  assert.ok(Array.isArray(report.rows) && report.rows.length >= 9);

  const byId = new Map(report.rows.map(r => [r.id, r]));
  const workerApp = byId.get('@barocss/cad-react/sdk#worker-app');
  const controls = byId.get('@barocss/cad-react/sdk#controls');
  const primitives = byId.get('@barocss/cad/api#primitives');
  const exportHook = byId.get('@barocss/cad-react/sdk#export');

  assert.ok(workerApp && workerApp.gzipKb <= 500, `worker-app exceeded 500 KB KPI: ${workerApp?.gzipKb}`);
  assert.ok(controls && controls.gzipKb <= 15, `controls bundle regressed: ${controls?.gzipKb}`);
  assert.ok(primitives && primitives.gzipKb <= 150, `cad/api primitives regressed: ${primitives?.gzipKb}`);
  assert.ok(exportHook && exportHook.gzipKb <= 260, `useCadExport regressed: ${exportHook?.gzipKb}`);
});
