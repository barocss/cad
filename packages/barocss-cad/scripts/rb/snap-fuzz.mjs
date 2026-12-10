// CLI runner for Grid & Face-Snap Kernel Robustness Fuzzer (#2173 Part 3).
// Usage:
//   node scripts/rb/snap-fuzz.mjs [--runs N] [--chains N] [--seed S|random] [--mode <mode>] [--minimise] [--save]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runSnapFuzzSuite } from './snap-fuzz-core.mjs';

const pkg = resolve(import.meta.dirname, '../..');
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};

const seedRaw = option('--seed', process.env.RB_SNAP_FUZZ_SEED ?? '20261210');
const seed = seedRaw === 'random' ? Math.floor(Math.random() * 2 ** 31) : Number(seedRaw);
const runs = Number(option('--runs', process.env.RB_SNAP_FUZZ_RUNS ?? 36));
const chains = Number(option('--chains', process.env.RB_SNAP_FUZZ_CHAINS ?? 12));
const chainLength = Number(option('--chain-length', 4));
const mode = option('--mode', undefined);
const minimise = args.includes('--no-minimise') ? false : true;
const save = args.includes('--save');

const cad = await import(pathToFileURL(join(pkg, 'dist/index.js')).href);
const report = runSnapFuzzSuite(cad, { seed, runs, chains, chainLength, mode, minimise });

console.log(
  `rb:snap-fuzz seed=${report.seed} pairs=${report.pairRuns} chains=${report.chainRuns} (${report.elapsedMs} ms)`,
);
console.log(
  `  pairs:  OK=${report.pairCounts.OK} REFUSED=${report.pairCounts.REFUSED} INVALID=${report.pairCounts.INVALID} IDENTITY_VIOLATION=${report.pairCounts.IDENTITY_VIOLATION} CRASH=${report.pairCounts.CRASH}`,
);
console.log(
  `  chains: OK=${report.chainCounts.OK} REFUSED=${report.chainCounts.REFUSED} INVALID=${report.chainCounts.INVALID} IDENTITY_VIOLATION=${report.chainCounts.IDENTITY_VIOLATION} CRASH=${report.chainCounts.CRASH}`,
);

if (report.findings.length > 0) {
  for (const f of report.findings) {
    console.log(`FINDING [${f.kind}#${f.index}] ${f.status}: ${f.detail}`);
    if (f.minimised) {
      console.log(`  minimised (${f.reductions} reductions): ${JSON.stringify(f.minimised)}`);
    }
    if (save) {
      const dir = join(pkg, 'robustness/corpus/snap-fuzz');
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `snap-${report.seed}-${f.kind}-${f.index}.json`);
      writeFileSync(file, JSON.stringify(f, null, 2) + '\n');
    }
  }
  process.exit(1);
}
process.exit(0);
