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
