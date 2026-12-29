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

export const BAROCAD_TEST_SUITES = Object.freeze([
  'barocad',
]);

export const CLI_TEST_SUITES = Object.freeze([
  'cad-cli-1',
  'cad-cli-2',
  'cad-cli-3',
  'cad-cli-4',
]);

// Ordered LPT (Longest Processing Time first) so slowest suites start immediately
// on all 4 vCPUs and never stall the tail of `test-sdk`.
export const SDK_TEST_SUITES = Object.freeze([
  'viewer',
  'cad-api-and-step',
  'gpu-contracts',
  'plugin-convergent-mesh',
  'plugin-wave2',
  'cad-parts-frames',
  'cad-react',
  'plugin-lattice-3mf',
  'cad-separated-packages',
  'cad-model-smoke',
  'physics',
  'plugin-vcarve-text',
  'starters',
  'ci-scripts',
  'plugin-plm-streaming',
  'plugin-runtime',
]);

export const ALL_TEST_SUITES = Object.freeze([
  ...BAROCAD_TEST_SUITES,
  ...CLI_TEST_SUITES,
  ...SDK_TEST_SUITES,
]);

const INTEROP_WORLD_READER_PREFIXES = Object.freeze([
  'packages/barocss-cad-interop/',
  'packages/barocss-cad/src/',
  'packages/barocss-cad/package.json',
  'packages/barocss-plugin-convergent-mesh/src/',
  'packages/barocss-plugin-convergent-mesh/package.json',
]);

const SUITE_PATH_TRIGGERS = Object.freeze([
  { suite: 'cad-api-and-step', prefixes: ['packages/barocss-cad/', 'packages/barocss-cad-model/', 'packages/barocss-cad-interop/'] },
  { suite: 'cad-model-smoke', prefixes: ['packages/barocss-cad/', 'packages/barocss-cad-model/', 'packages/barocss-cad-interop/'] },
  { suite: 'cad-react', prefixes: ['packages/barocss-cad-react/', 'packages/barocss-viewer/'] },
  { suite: 'cad-parts-frames', prefixes: ['packages/barocss-cad-parts/', 'packages/barocss-cad-frames/', 'packages/barocss-cad-sheet/'] },
  { suite: 'cad-cli-1', prefixes: ['packages/barocss-cad-cli/', 'packages/barocss-cad-agent/'] },
  { suite: 'cad-cli-2', prefixes: ['packages/barocss-cad-cli/', 'packages/barocss-cad-agent/'] },
  { suite: 'cad-cli-3', prefixes: ['packages/barocss-cad-cli/', 'packages/barocss-cad-agent/'] },
  { suite: 'cad-cli-4', prefixes: ['packages/barocss-cad-cli/', 'packages/barocss-cad-agent/'] },
  { suite: 'barocad', prefixes: ['packages/barocss-barocad/'] },
  { suite: 'cad-separated-packages', prefixes: ['packages/barocss-cad-solver/', 'packages/barocss-cad-drawing/', 'packages/barocss-cad-agent/', 'packages/barocss-cad-cae/'] },
  { suite: 'plugin-plm-streaming', prefixes: ['packages/barocss-plugin-plm-streaming/'] },
  { suite: 'plugin-wave2', prefixes: ['packages/barocss-plugin-ai-diff/', 'packages/barocss-plugin-mold-plastics/'] },
  { suite: 'plugin-convergent-mesh', prefixes: ['packages/barocss-plugin-convergent-mesh/'] },
  { suite: 'plugin-lattice-3mf', prefixes: ['packages/barocss-plugin-lattice-3mf/'] },
  { suite: 'plugin-vcarve-text', prefixes: ['packages/barocss-plugin-vcarve-text/'] },
  { suite: 'plugin-runtime', prefixes: ['packages/barocss-plugin-runtime/'] },
  { suite: 'physics', prefixes: ['packages/barocss-physics/'] },
  { suite: 'viewer', prefixes: ['packages/barocss-viewer/'] },
  { suite: 'gpu-contracts', prefixes: ['packages/barocss-gpu/'] },
  { suite: 'starters', prefixes: ['examples/starters/'] },
]);

const DOC_ONLY_EXT_RE = /\.(?:md|mdx|txt|png|jpg|jpeg|svg)$/i;
const TS_OR_MANIFEST_RE = /(?:\.(?:ts|tsx|mts|cts|d\.ts)|tsconfig[^/]*\.json|package\.json)$/;
const SEMVER_TOKEN_RE = /\b\d+\.\d+\.\d+\b/g;

const RELEASE_BUMP_EXACT_FILES = Object.freeze(new Set([
  'CHANGELOG.md',
  'plugin.json',
  '.claude-plugin/plugin.json',
  '.claude-plugin/marketplace.json',
  '.codex-plugin/plugin.json',
  '.github/plugin/plugin.json',
  'packages/barocss-cad/src/features/library.ts',
  'packages/barocss-cad-cli/src/mcp.ts',
  'packages/barocss-cad-model/src/engine/trustedCache.ts',
]));

function normalizePosixRelPath(raw) {
  return String(raw).replace(/\\/g, '/').replace(/^\.\//, '');
}

function isGlobalInfra(file) {
  return GLOBAL_CONFIG_FILES.includes(file);
}

function isMarkdownOrMedia(file) {
  return DOC_ONLY_EXT_RE.test(file) && !file.startsWith('apps/library-docs/');
}

/**
 * Strict file allowlist for lockstep `chore(release): prepare vX.Y.Z` commits.
 * Any file outside this allowlist forces normal CI lane classification.
 */
export function isReleaseBumpAllowedFile(rawFile) {
  const file = normalizePosixRelPath(rawFile);
  if (!file) return false;
  if (RELEASE_BUMP_EXACT_FILES.has(file)) return true;
  if (isMarkdownOrMedia(file)) return true;
  if (/^packages\/[^/]+\/package\.json$/.test(file)) return true;
  if (/^examples\/starters\/[^/]+\/package\.json$/.test(file)) return true;
  if (/^packages\/barocss-cad-[^/]+\/src\/plugin-v3\.ts$/.test(file)) return true;
  if (/^packages\/barocss-plugin-[^/]+\/src\/plugin\.ts$/.test(file)) return true;
  return false;
}

/**
 * Verifies that a single non-markdown file's `git diff -U0` output mutates
 * strictly SemVer tokens (`X.Y.Z`) to a single consistent target version, with
 * zero added/removed lines, dependency edits, code changes, mode changes, or renames.
 */
export function parsePureSemverBumpFileDiff(diffText) {
  if (typeof diffText !== 'string' || !diffText.trim()) {
    return { ok: false, targetVersion: null };
  }
  const lines = diffText.replace(/\r\n/g, '\n').split('\n');
  if (lines.at(-1) === '') lines.pop();

  const FORBIDDEN_HEADER_RE = /^(?:old mode|new mode|new file mode|deleted file mode|similarity index|dissimilarity index|rename from|rename to|copy from|copy to|Binary files |GIT binary patch)/;
  const ALLOWED_PRE_HUNK_RE = /^(?:diff --git |index |--- |\+\+\+ )/;

  const hunks = [];
  let current = null;

  for (const line of lines) {
    if (FORBIDDEN_HEADER_RE.test(line)) {
      return { ok: false, targetVersion: null };
    }
    if (line.startsWith('@@ ')) {
      current = { minus: [], plus: [], minusNoEol: false, plusNoEol: false, lastSide: null };
      hunks.push(current);
      continue;
    }
    if (!current) {
      if (!ALLOWED_PRE_HUNK_RE.test(line)) {
        return { ok: false, targetVersion: null };
      }
      continue;
    }
    if (line.startsWith('diff --git ')) {
      return { ok: false, targetVersion: null };
    }
    if (line.startsWith('-')) {
      current.minus.push(line.slice(1));
      current.lastSide = 'minus';
    } else if (line.startsWith('+')) {
      current.plus.push(line.slice(1));
      current.lastSide = 'plus';
    } else if (line === '\\ No newline at end of file') {
      if (current.lastSide === 'minus') current.minusNoEol = true;
      else if (current.lastSide === 'plus') current.plusNoEol = true;
      else return { ok: false, targetVersion: null };
    } else {
      return { ok: false, targetVersion: null };
    }
  }

  if (hunks.length === 0) {
    return { ok: false, targetVersion: null };
  }

  const changedNewVersions = new Set();
  for (const hunk of hunks) {
    if (hunk.minus.length === 0 || hunk.minus.length !== hunk.plus.length) {
      return { ok: false, targetVersion: null };
    }
    if (hunk.minusNoEol !== hunk.plusNoEol) {
      return { ok: false, targetVersion: null };
    }
    for (let i = 0; i < hunk.minus.length; i++) {
      const oldLine = hunk.minus[i];
      const newLine = hunk.plus[i];
      if (oldLine === newLine) {
        return { ok: false, targetVersion: null };
      }
      const oldVers = oldLine.match(SEMVER_TOKEN_RE) ?? [];
      const newVers = newLine.match(SEMVER_TOKEN_RE) ?? [];
      if (oldVers.length === 0 || oldVers.length !== newVers.length) {
        return { ok: false, targetVersion: null };
      }
      if (oldLine.replace(SEMVER_TOKEN_RE, '<SEMVER>') !== newLine.replace(SEMVER_TOKEN_RE, '<SEMVER>')) {
        return { ok: false, targetVersion: null };
      }
      let changedCount = 0;
      for (let k = 0; k < newVers.length; k++) {
        if (oldVers[k] !== newVers[k]) {
          changedNewVersions.add(newVers[k]);
          changedCount++;
        }
      }
      if (changedCount === 0) {
        return { ok: false, targetVersion: null };
      }
    }
  }

  if (changedNewVersions.size !== 1) {
    return { ok: false, targetVersion: null };
  }
  return { ok: true, targetVersion: [...changedNewVersions][0] };
}

/**
 * Returns true if and only if the commit/PR is a pure lockstep release version bump
 * (`CHANGELOG.md` + `packages/barocss-cad/package.json` + allowlisted manifests/version constants,
 * where every non-markdown diff line changes strictly SemVer literals to one target version).
 */
export function isPureReleaseBumpCommit({ files, readFileDiff } = {}) {
  if (!Array.isArray(files) || files.length === 0 || typeof readFileDiff !== 'function') {
    return false;
  }
  const normalized = files.map(normalizePosixRelPath).filter(Boolean);
  if (normalized.length === 0) return false;
  if (!normalized.includes('CHANGELOG.md')) return false;
  if (!normalized.includes('packages/barocss-cad/package.json')) return false;

  for (const file of normalized) {
    if (!isReleaseBumpAllowedFile(file)) return false;
  }

  let lockstepVersion = null;
  let checkedNonMarkdownCount = 0;
  for (const file of normalized) {
    if (isMarkdownOrMedia(file)) continue;
    const diffText = readFileDiff(file);
    const parsed = parsePureSemverBumpFileDiff(diffText);
    if (!parsed.ok) return false;
    if (lockstepVersion === null) {
      lockstepVersion = parsed.targetVersion;
    } else if (lockstepVersion !== parsed.targetVersion) {
      return false;
    }
    checkedNonMarkdownCount++;
  }

  return checkedNonMarkdownCount > 0 && lockstepVersion !== null;
}

/**
 * Returns true if the change touches ONLY AnTT formal specs (`packages/barocss-cad/specs/antt/**`),
 * AnTT invariant check scripts (`scripts/check-antt-invariants*`), and optional non-docs markdown/media.
 */
export function isAnTTOnlyChange(files, { forceAll = false } = {}) {
  if (forceAll || !Array.isArray(files) || files.length === 0) return false;
  let sawAnTT = false;
  for (const raw of files) {
    const file = normalizePosixRelPath(raw);
    if (!file) continue;
    if (isGlobalInfra(file)) return false;
    if (
      file.startsWith('packages/barocss-cad/specs/antt/') ||
      file.startsWith('scripts/check-antt-invariants')
    ) {
      sawAnTT = true;
      continue;
    }
    if (isMarkdownOrMedia(file)) {
      continue;
    }
    return false;
  }
  return sawAnTT;
}

/**
 * Returns true when `@barocss/cad-interop` world-reader source/physical contract type-checks
 * should run on a pull request (i.e. interop, kernel src, convergent-mesh src, or global infra changed).
 */
export function shouldRunInteropWorldReader(files, { forceAll = false } = {}) {
  if (forceAll || !Array.isArray(files) || files.length === 0) return true;
  for (const raw of files) {
    const file = normalizePosixRelPath(raw);
    if (!file) continue;
    if (isGlobalInfra(file)) return true;
    if (INTEROP_WORLD_READER_PREFIXES.some(prefix => file.startsWith(prefix))) {
      return true;
    }
  }
  return false;
}

/**
 * Selects the subset of `ALL_TEST_SUITES` affected by `files` for pull_request CI.
 * Always includes `ci-scripts`; returns all suites on `forceAll`, empty file list, or global config edits.
 */
export function selectAffectedTestSuites(files, { forceAll = false } = {}) {
  if (forceAll || !Array.isArray(files) || files.length === 0) {
    return [...ALL_TEST_SUITES];
  }
  const selected = new Set(['ci-scripts']);
  for (const raw of files) {
    const file = normalizePosixRelPath(raw);
    if (!file) continue;
    if (isGlobalInfra(file)) {
      return [...ALL_TEST_SUITES];
    }
    for (const { suite, prefixes } of SUITE_PATH_TRIGGERS) {
      if (prefixes.some(prefix => file.startsWith(prefix))) {
        selected.add(suite);
      }
    }
  }
  return ALL_TEST_SUITES.filter(suite => selected.has(suite));
}

/**
 * Splits affected test suites across the 3 parallel GitHub Actions test runners
 * (`test-barocad`, `test-cli`, `test-sdk`), preserving each runner's LPT order.
 */
export function partitionAffectedTestSuites(suites) {
  const selected = new Set(Array.isArray(suites) ? suites : []);
  const test_suites_barocad = BAROCAD_TEST_SUITES.filter(suite => selected.has(suite));
  const test_suites_cli = CLI_TEST_SUITES.filter(suite => selected.has(suite));
  const test_suites_sdk = SDK_TEST_SUITES.filter(suite => selected.has(suite));
  return {
    run_test_barocad: test_suites_barocad.length > 0,
    run_test_cli: test_suites_cli.length > 0,
    run_test_sdk: test_suites_sdk.length > 0,
    test_suites_barocad,
    test_suites_cli,
    test_suites_sdk,
  };
}

/**
 * Resolves full GitHub Actions lane flags, routing verified pure release bumps
 * to the lightweight `release-check` lane instead of rebuilding/retesting unchanged code.
 */
export function resolveCiLanes({ files, forceAll = false, readFileDiff } = {}) {
  if (!forceAll && isPureReleaseBumpCommit({ files, readFileDiff })) {
    return {
      run_type_check: false,
      run_libs_build: false,
      run_apps_build: false,
      run_docs: false,
      run_tests: false,
      run_projection: false,
      run_release_check: true,
    };
  }
  return {
    ...classifyChangedFiles(files, { forceAll }),
    run_release_check: false,
  };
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
      file.startsWith('packages/barocss-cad/specs/') ||
      file.startsWith('packages/barocss-cad-interop/examples/') ||
      file === 'scripts/build-library.mjs' ||
      file === 'scripts/build-workspace-tsc.mjs' ||
      file.startsWith('scripts/validator-meta') ||
      file.startsWith('scripts/check-validator-meta') ||
      file.startsWith('scripts/check-antt-invariants')
    ) {
      run_libs_build = true;
      run_apps_build = true;
    }

    // App build lane: any of the 3 Vite apps changed.
    if (/^apps\/(?:cad-studio|casual-studio|cad-viewer)\/(?:src\/|index\.html$|package\.json$|vite\.config\.|tsconfig)/.test(file)) {
      run_apps_build = true;
    }

    // Unit/integration test lane: packages, apps (non-docs), starters, or scripts.
    if (
      file.startsWith('packages/') ||
      file.startsWith('apps/cad-studio/') ||
      file.startsWith('apps/casual-studio/') ||
      file.startsWith('apps/cad-viewer/') ||
      file.startsWith('examples/starters/') ||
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

function tryGitRaw(args) {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

function detectFilesFromGitEnv() {
  const eventName = process.env.EVENT_NAME ?? '';
  if (eventName === 'workflow_dispatch') return { forceAll: true, files: [], range: null };

  const baseSha =
    eventName === 'pull_request'
      ? (process.env.PR_BASE_SHA ?? '')
      : (process.env.PUSH_BEFORE_SHA ?? '');
  const headSha = process.env.PUSH_SHA || 'HEAD';

  if (!baseSha || /^0+$/.test(baseSha)) {
    return { forceAll: true, files: [], range: null };
  }

  if (tryGit(['cat-file', '-e', `${baseSha}^{commit}`]) === null) {
    tryGit(['fetch', '--no-tags', '--depth=1', 'origin', baseSha]);
  }
  if (tryGit(['cat-file', '-e', `${baseSha}^{commit}`]) === null) {
    return { forceAll: true, files: [], range: null };
  }

  const range = eventName === 'pull_request' && tryGit(['merge-base', baseSha, headSha])
    ? `${baseSha}...${headSha}`
    : `${baseSha}..${headSha}`;
  const out = tryGit(['diff', '--name-only', range]);
  if (out === null) return { forceAll: true, files: [], range: null };
  return { forceAll: false, files: out.split('\n').map(s => s.trim()).filter(Boolean), range };
}

function main() {
  const args = process.argv.slice(2);
  const filesIdx = args.indexOf('--files');
  const rangeIdx = args.indexOf('--range');
  const outIdx = args.indexOf('--github-output');

  const explicitRange = rangeIdx >= 0 && args[rangeIdx + 1] !== undefined ? args[rangeIdx + 1] : null;
  const detected =
    filesIdx >= 0 && args[filesIdx + 1] !== undefined
      ? { forceAll: false, files: args[filesIdx + 1].split(',').map(s => s.trim()).filter(Boolean), range: explicitRange }
      : explicitRange
        ? {
            forceAll: false,
            files: (tryGit(['diff', '--name-only', explicitRange]) ?? '').split('\n').map(s => s.trim()).filter(Boolean),
            range: explicitRange,
          }
        : detectFilesFromGitEnv();

  const readFileDiff = detected.range
    ? (file) => tryGitRaw(['diff', '-U0', detected.range, '--', file])
    : undefined;

  const result = resolveCiLanes({
    files: detected.files,
    forceAll: detected.forceAll,
    readFileDiff,
  });
  const run_antt_only = !result.run_release_check && isAnTTOnlyChange(detected.files, { forceAll: detected.forceAll });
  const run_interop_world_reader = !result.run_release_check && shouldRunInteropWorldReader(detected.files, { forceAll: detected.forceAll });
  const selectedSuites = selectAffectedTestSuites(detected.files, { forceAll: detected.forceAll });
  const test_suites = selectedSuites.join(',');
  const partitioned = partitionAffectedTestSuites(selectedSuites);

  const outputs = {
    ...result,
    run_antt_only,
    run_interop_world_reader,
    test_suites,
    run_test_barocad: partitioned.run_test_barocad,
    run_test_cli: partitioned.run_test_cli,
    run_test_sdk: partitioned.run_test_sdk,
    test_suites_barocad: partitioned.test_suites_barocad.join(','),
    test_suites_cli: partitioned.test_suites_cli.join(','),
    test_suites_sdk: partitioned.test_suites_sdk.join(','),
  };
  const summary = {
    forceAll: detected.forceAll,
    changedCount: detected.files.length,
    ...outputs,
  };
  console.log(JSON.stringify(summary, null, 2));

  if (outIdx >= 0 && args[outIdx + 1]) {
    const lines = Object.entries(outputs)
      .map(([k, v]) => `${k}=${typeof v === 'boolean' ? (v ? 'true' : 'false') : String(v)}`)
      .join('\n') + '\n';
    appendFileSync(args[outIdx + 1], lines, 'utf8');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
