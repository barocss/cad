#!/usr/bin/env node
/**
 * Path-based affected CI classifier for barocss/cad (#3229 / Stage A multi-agent topology).
 *
 * Classifies changed files into independent CI lanes so unrelated PRs (e.g. Studio UI,
 * pure kernel tests, or docs edits) skip heavy unrelated runners (2x projection shards,
 * library-docs verification, redundant app builds) while keeping every real dependency safe.
 *
 * Usage (in GitHub Actions):
 *   node scripts/ci-affected.mjs --github-output "$GITHUB_OUTPUT"
 * Usage (local dry-run):
 *   node scripts/ci-affected.mjs --files "packages/barocss-cad/src/io/dxf-import.ts"
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ALL_TRUE = Object.freeze({
  run_type_check: true,
  run_libs_build: true,
  run_apps_build: true,
  run_docs: true,
  run_tests: true,
  run_projection: true,
});

const PROJECTION_PREFIXES = Object.freeze([
  'packages/barocss-cad/src/',
  'packages/barocss-cad/package.json',
  'packages/barocss-cad-projection/',
]);

const GLOBAL_CONFIG_FILES = Object.freeze([
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'package.json',
  '.github/workflows/cad-ci.yml',
  'scripts/ci-affected.mjs',
]);

const DOC_ONLY_EXT_RE = /\.(?:md|mdx|txt|png|jpg|jpeg|svg)$/i;
const TS_OR_MANIFEST_RE = /(?:\.(?:ts|tsx|mts|cts|d\.ts)|tsconfig[^/]*\.json|package\.json)$/;

function isGlobalInfra(file) {
  return GLOBAL_CONFIG_FILES.includes(file);
}

function isMarkdownOrMedia(file) {
  return DOC_ONLY_EXT_RE.test(file) && !file.startsWith('apps/library-docs/');
}

/**
 * Pure classifier taking POSIX relative file paths.
 * Returns boolean flags indicating which CI lanes must run.
 */
export function classifyChangedFiles(files, { forceAll = false } = {}) {
  if (forceAll || !Array.isArray(files) || files.length === 0) {
    return { ...ALL_TRUE };
  }

  let run_type_check = false;
  let run_libs_build = false;
  let run_apps_build = false;
  let run_docs = false;
  let run_tests = false;
  let run_projection = false;

  for (const raw of files) {
    const file = String(raw).replace(/\\/g, '/').replace(/^\.\//, '');
    if (!file) continue;

    if (isGlobalInfra(file)) {
      return { ...ALL_TRUE };
    }

    // Documentation lane: strictly scoped to apps/library-docs/ so Studio/kernel PRs never burn docs runners.
    if (file.startsWith('apps/library-docs/')) {
      run_docs = true;
      continue;
    }

    // Non-docs markdown / image files (e.g. README.md, BENCHMARKS.md, LICENSE) never break code/builds.
    if (isMarkdownOrMedia(file)) {
      continue;
    }

    // Projection 2-shard lane: only when kernel runtime source or cad-projection itself changes.
    if (PROJECTION_PREFIXES.some(prefix => file.startsWith(prefix))) {
      run_projection = true;
    }

    // Type-check lane: TS sources, manifests, tsconfig, or type-check/dep-check scripts.
    if (
      TS_OR_MANIFEST_RE.test(file) ||
      file === 'scripts/type-check.mjs' ||
      file === 'scripts/check-deps.mjs' ||
      file === 'scripts/check-deps-baseline.json'
    ) {
      run_type_check = true;
    }

    // Library build lane: package sources/manifests/build scripts (skip on pure tests/scripts outside build).
    if (
      /^packages\/[^/]+\/(?:src\/|package\.json$|tsconfig[^/]*\.json$|scripts\/build\.mjs$|build-[^/]+\.mjs$)/.test(file) ||
      file.startsWith('packages/barocss-cad-interop/examples/') ||
      file === 'scripts/build-library.mjs' ||
      file === 'scripts/build-workspace-tsc.mjs' ||
      file.startsWith('scripts/validator-meta') ||
      file.startsWith('scripts/check-validator-meta')
    ) {
      run_libs_build = true;
      run_apps_build = true;
    }

    // App build lane: any of the 3 Vite apps changed.
    if (/^apps\/(?:cad-studio|casual-studio|cad-viewer)\/(?:src\/|index\.html$|package\.json$|vite\.config\.|tsconfig)/.test(file)) {
      run_apps_build = true;
    }

    // Unit/integration test lane: packages, apps (non-docs), or scripts.
    if (
      file.startsWith('packages/') ||
      file.startsWith('apps/cad-studio/') ||
      file.startsWith('apps/casual-studio/') ||
      file.startsWith('apps/cad-viewer/') ||
      file.startsWith('scripts/')
    ) {
      run_tests = true;
    }
  }

  return {
    run_type_check,
    run_libs_build,
    run_apps_build,
    run_docs,
    run_tests,
    run_projection,
  };
}

function tryGit(args) {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

function detectFilesFromGitEnv() {
  const eventName = process.env.EVENT_NAME ?? '';
  if (eventName === 'workflow_dispatch') return { forceAll: true, files: [] };

  const baseSha =
    eventName === 'pull_request'
      ? (process.env.PR_BASE_SHA ?? '')
      : (process.env.PUSH_BEFORE_SHA ?? '');
  const headSha = process.env.PUSH_SHA || 'HEAD';

  if (!baseSha || /^0+$/.test(baseSha)) {
    return { forceAll: true, files: [] };
  }

  if (tryGit(['cat-file', '-e', `${baseSha}^{commit}`]) === null) {
    tryGit(['fetch', '--no-tags', '--depth=1', 'origin', baseSha]);
  }
  if (tryGit(['cat-file', '-e', `${baseSha}^{commit}`]) === null) {
    return { forceAll: true, files: [] };
  }

  const range = eventName === 'pull_request' && tryGit(['merge-base', baseSha, headSha])
    ? `${baseSha}...${headSha}`
    : `${baseSha}..${headSha}`;
  const out = tryGit(['diff', '--name-only', range]);
  if (out === null) return { forceAll: true, files: [] };
  return { forceAll: false, files: out.split('\n').map(s => s.trim()).filter(Boolean) };
}

function main() {
  const args = process.argv.slice(2);
  const filesIdx = args.indexOf('--files');
  const outIdx = args.indexOf('--github-output');

  const detected =
    filesIdx >= 0 && args[filesIdx + 1] !== undefined
      ? { forceAll: false, files: args[filesIdx + 1].split(',').map(s => s.trim()).filter(Boolean) }
      : detectFilesFromGitEnv();

  const result = classifyChangedFiles(detected.files, { forceAll: detected.forceAll });
  const summary = {
    forceAll: detected.forceAll,
    changedCount: detected.files.length,
    ...result,
  };
  console.log(JSON.stringify(summary, null, 2));

  if (outIdx >= 0 && args[outIdx + 1]) {
    const lines = Object.entries(result).map(([k, v]) => `${k}=${v ? 'true' : 'false'}`).join('\n') + '\n';
    appendFileSync(args[outIdx + 1], lines, 'utf8');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
