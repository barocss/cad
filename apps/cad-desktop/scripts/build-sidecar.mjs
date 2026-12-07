#!/usr/bin/env node
// Bundles the unified BaroCSS CAD Desktop sidecar daemon (`desktopDaemon.ts`) into
// `src-tauri/binaries/barocss-cad-daemon-<target-triple>` for Tauri v2 `bundle.externalBin`.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execSync } from 'node:child_process';

const desktopRoot = resolve(import.meta.dirname, '..');
const repoRoot = resolve(desktopRoot, '../..');
const binariesDir = join(desktopRoot, 'src-tauri/binaries');
mkdirSync(binariesDir, { recursive: true });

function detectTargetTriple() {
  if (process.env.TAURI_ENV_TARGET_TRIPLE) return process.env.TAURI_ENV_TARGET_TRIPLE;
  try {
    const out = execSync('rustc -vV', { encoding: 'utf8' });
    const match = out.match(/^host:\s*(.+)$/m);
    if (match?.[1]) return match[1].trim();
  } catch {
    // Fallback when rustc is not installed on CI web-only builders.
  }
  const archMap = { arm64: 'aarch64', x64: 'x86_64' };
  const arch = archMap[process.arch] ?? process.arch;
  if (process.platform === 'darwin') return `${arch}-apple-darwin`;
  if (process.platform === 'win32') return `${arch}-pc-windows-msvc`;
  return `${arch}-unknown-linux-gnu`;
}

const triple = detectTargetTriple();
const outPath = join(binariesDir, `barocss-cad-daemon-${triple}${process.platform === 'win32' ? '.exe' : ''}`);
const entryScript = join(repoRoot, 'apps/cad-studio/scripts/desktop-daemon.mjs');

if (process.platform === 'win32') {
  writeFileSync(
    `${outPath}.cmd`,
    `@echo off\r\nnode "${entryScript}" %*\r\n`,
    'utf8',
  );
  console.log(`Prepared Windows sidecar launcher: ${outPath}.cmd`);
} else {
  writeFileSync(
    outPath,
    `#!/usr/bin/env sh\nexec node "${entryScript}" "$@"\n`,
    'utf8',
  );
  chmodSync(outPath, 0o755);
  console.log(`Prepared sidecar launcher: ${outPath}`);
}
