#!/usr/bin/env node
// #1535: Semantic versioning validation & GitHub Release notes generator for @barocss/* packages.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const PUBLISHABLE_PACKAGES = Object.freeze([
  'packages/barocss-cad',
  'packages/barocss-cad-solver',
  'packages/barocss-plugin-plm-streaming',
  'packages/barocss-plugin-ai-diff',
  'packages/barocss-plugin-mold-plastics',
  'packages/barocss-plugin-convergent-mesh',
  'packages/barocss-plugin-lattice-3mf',
  'packages/barocss-plugin-vcarve-text',
  'packages/barocss-cad-frames',
  'packages/barocss-cad-sheet',
  'packages/barocss-cad-parts',
  'packages/barocss-cad-cae',
  'packages/barocss-cad-interop',
  'packages/barocss-cad-projection',
  'packages/barocss-physics',
  'packages/barocss-gpu',
  'packages/barocss-viewer',
  'packages/barocss-cad-react',
  'packages/barocss-cad-model',
  'packages/barocss-cad-drawing',
  'packages/barocss-cad-agent',
  'packages/barocss-barocad',
  'packages/barocss-plugin-runtime',
  'packages/barocss-cad-cli',
]);

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemver(version) {
  const m = SEMVER_RE.exec(String(version).trim().replace(/^v/, ''));
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

export function bumpSemver(version, kind) {
  const parsed = parseSemver(version);
  if (!parsed) throw new Error(`Invalid SemVer: ${version}`);
  if (kind === 'major') return `${parsed.major + 1}.0.0`;
  if (kind === 'minor') return `${parsed.major}.${parsed.minor + 1}.0`;
  if (kind === 'patch') return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
  throw new Error(`Unsupported SemVer bump kind: ${kind}`);
}

export function readPublishableManifests(rootDir = ROOT) {
  return PUBLISHABLE_PACKAGES.map(relPath => {
    const pkgPath = resolve(rootDir, relPath, 'package.json');
    if (!existsSync(pkgPath)) throw new Error(`Missing publishable package manifest: ${pkgPath}`);
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    if (!pkg.name || !parseSemver(pkg.version)) {
      throw new Error(`Invalid name/version in ${pkgPath}: ${pkg.name}@${pkg.version}`);
    }
    return { relPath, name: pkg.name, version: pkg.version };
  });
}

export function validateReleaseManifests(manifests, { expectedTag } = {}) {
  const errors = [];
  const versions = new Set();
  for (const m of manifests) {
    if (!parseSemver(m.version)) {
      errors.push(`${m.name}: invalid SemVer "${m.version}"`);
      continue;
    }
    if (m.version === '0.0.0') {
      errors.push(`${m.name}: version must not be 0.0.0`);
    }
    versions.add(m.version);
  }
  if (versions.size > 1) {
    errors.push(`Lockstep version mismatch across publishable SDKs: ${[...versions].join(', ')}`);
  }
  const version = versions.size === 1 ? [...versions][0] : null;
  if (expectedTag !== undefined) {
    const normalizedTag = String(expectedTag).trim().replace(/^v/, '');
    if (!parseSemver(normalizedTag)) {
      errors.push(`Release tag "${expectedTag}" is not valid SemVer`);
    } else if (version && normalizedTag !== version) {
      errors.push(`Release tag "${expectedTag}" does not match package lockstep version "${version}"`);
    }
  }
  return { ok: errors.length === 0, version, errors };
}

export function groupConventionalCommits(lines) {
  const groups = { feat: [], fix: [], perf: [], other: [] };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (/^feat(\([^)]+\))?!?:/.test(line)) groups.feat.push(line);
    else if (/^fix(\([^)]+\))?!?:/.test(line)) groups.fix.push(line);
    else if (/^perf(\([^)]+\))?!?:/.test(line)) groups.perf.push(line);
    else groups.other.push(line);
  }
  return groups;
}

export function buildReleaseNotes({ tag, manifests, commitLines }) {
  const groups = groupConventionalCommits(commitLines);
  const out = [
    `# barocss/cad ${tag}`,
    '',
    '## Published Workspace Packages',
    ...manifests.map(m => `- \`${m.name}\` (\`${m.version}\`)`),
    '',
  ];
  const sections = [
    ['Features', groups.feat],
    ['Bug Fixes', groups.fix],
    ['Performance', groups.perf],
    ['Maintenance & Docs', groups.other],
  ];
  for (const [title, items] of sections) {
    if (!items.length) continue;
    out.push(`## ${title}`);
    for (const item of items) out.push(`- ${item}`);
    out.push('');
  }
  return out.join('\n').trim() + '\n';
}

function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes('--check');
  const tagIdx = args.indexOf('--tag');
  const outIdx = args.indexOf('--out');
  const manifests = readPublishableManifests(ROOT);
  const explicitTag = tagIdx >= 0 ? args[tagIdx + 1] : undefined;
  const tag = explicitTag ?? `v${manifests[0].version}`;
  const outFile = outIdx >= 0 ? args[outIdx + 1] : null;

  const validation = validateReleaseManifests(manifests, { expectedTag: explicitTag });
  if (!validation.ok) {
    for (const err of validation.errors) console.error(`release-notes validation failed: ${err}`);
    process.exit(1);
  }

  if (checkOnly) {
    console.log(`release-notes --check OK (${manifests.length} packages verified at lockstep ${validation.version})`);
    for (const m of manifests) console.log(`  - ${m.name}@${m.version}`);
    return;
  }

  let commitLines = [];
  try {
    const raw = execSync('git log -n 40 --pretty=format:%s', { cwd: ROOT, encoding: 'utf8' });
    commitLines = raw.split('\n').filter(Boolean);
  } catch {
    commitLines = [];
  }

  const notes = buildReleaseNotes({ tag, manifests, commitLines });
  if (outFile) writeFileSync(resolve(ROOT, outFile), notes, 'utf8');
  else process.stdout.write(notes);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
