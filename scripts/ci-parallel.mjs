/* eslint-disable no-console */
// Zero-dependency parallel command runner for CI build & test stages (#2984).
//
// Usage:
//   node scripts/ci-parallel.mjs [--concurrency=N] [--only=label1,label2,...] "label::shell command" ...
import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';

const DEFAULT_MAX_CONCURRENCY = 4;

export function parseParallelArgs(argv) {
  let concurrency = Math.max(1, Math.min(DEFAULT_MAX_CONCURRENCY, availableParallelism()));
  let onlyLabels = null;
  const tasks = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg.startsWith('--concurrency=')) {
      const n = Number(arg.slice('--concurrency='.length));
      if (!Number.isInteger(n) || n < 1) throw new Error(`Invalid --concurrency value: ${arg}`);
      concurrency = n;
    } else if (arg === '--concurrency' && i + 1 < argv.length) {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1) throw new Error(`Invalid --concurrency value: ${n}`);
      concurrency = n;
    } else if (arg.startsWith('--only=')) {
      const raw = arg.slice('--only='.length).trim();
      if (raw && raw !== 'all') {
        const items = raw.split(',').map(s => s.trim()).filter(Boolean);
        onlyLabels = onlyLabels ? [...onlyLabels, ...items] : items;
      }
    } else if (arg === '--only' && i + 1 < argv.length) {
      const raw = argv[++i].trim();
      if (raw && raw !== 'all') {
        const items = raw.split(',').map(s => s.trim()).filter(Boolean);
        onlyLabels = onlyLabels ? [...onlyLabels, ...items] : items;
      }
    } else {
      const sepIdx = arg.indexOf('::');
      const label = sepIdx > 0 ? arg.slice(0, sepIdx).trim() : arg.trim();
      const command = sepIdx > 0 ? arg.slice(sepIdx + 2).trim() : arg.trim();
      if (!command) throw new Error(`Empty command specification: ${arg}`);
      tasks.push({ label, command });
    }
  }

  if (!tasks.length) {
    throw new Error('ci-parallel: expected at least one "label::command" argument');
  }

  let selectedTasks = tasks;
  if (onlyLabels && onlyLabels.length > 0) {
    const availableLabels = new Set(tasks.map(t => t.label));
    for (const label of onlyLabels) {
      if (!availableLabels.has(label)) {
        throw new Error(`ci-parallel: unknown task label "${label}" in --only`);
      }
    }
    const onlySet = new Set(onlyLabels);
    selectedTasks = tasks.filter(t => onlySet.has(t.label));
  }

  return { concurrency: Math.min(concurrency, selectedTasks.length), tasks: selectedTasks };
}

function runShellTask(task) {
  const startedAt = Date.now();
  return new Promise(resolve => {
    const child = spawn(task.command, {
      shell: true,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks = [];
    child.stdout.on('data', chunk => chunks.push(chunk));
    child.stderr.on('data', chunk => chunks.push(chunk));
    child.on('error', err => {
      resolve({
        ...task,
        code: 1,
        signal: null,
        durationMs: Date.now() - startedAt,
        output: Buffer.concat(chunks).toString('utf8') + `\n${err.message}\n`,
      });
    });
    child.on('close', (code, signal) => {
      resolve({
        ...task,
        code: code ?? 1,
        signal,
        durationMs: Date.now() - startedAt,
        output: Buffer.concat(chunks).toString('utf8'),
      });
    });
  });
}

export async function runParallelTasks(tasks, concurrency) {
  const results = new Array(tasks.length);
  let nextIdx = 0;

  async function worker() {
    while (nextIdx < tasks.length) {
      const idx = nextIdx++;
      const task = tasks[idx];
      console.log(`[ci-parallel] START ${task.label}`);
      const res = await runShellTask(task);
      results[idx] = res;
      const secs = (res.durationMs / 1000).toFixed(1);
      const status = res.code === 0 ? 'PASS' : `FAIL (exit=${res.code}${res.signal ? `, signal=${res.signal}` : ''})`;
      console.log(`[ci-parallel] ${status} ${task.label} (${secs}s)`);
      if (res.code !== 0 && res.output.trim()) {
        process.stderr.write(`\n--- Output: ${task.label} ---\n${res.output}\n--- End: ${task.label} ---\n`);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker()));
  return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const startedAll = Date.now();
  const { concurrency, tasks } = parseParallelArgs(process.argv.slice(2));
  console.log(`[ci-parallel] Running ${tasks.length} task(s) with concurrency=${concurrency}`);
  const results = await runParallelTasks(tasks, concurrency);
  const failed = results.filter(r => r.code !== 0);
  const totalSecs = ((Date.now() - startedAll) / 1000).toFixed(1);
  console.log(`[ci-parallel] Summary (${totalSecs}s wall):`);
  for (const r of results) {
    console.log(`  ${r.code === 0 ? '✓' : '✗'} ${r.label} — ${(r.durationMs / 1000).toFixed(1)}s`);
  }
  if (failed.length) {
    console.error(`[ci-parallel] ${failed.length}/${results.length} task(s) failed.`);
    process.exit(1);
  }
}
