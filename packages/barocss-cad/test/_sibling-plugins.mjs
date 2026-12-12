// Shared helper for tests inside packages/barocss-cad/test/ that exercise sibling package
// features extracted into @barocss/cad-frames and @barocss/cad-parts.
// Registers a lightweight Node ESM resolve hook so sibling dist bundles resolve `@barocss/cad`
// to this package's built `dist/` singleton (matching the test's own `../dist/index.js` import).
import { existsSync } from 'node:fs';
import { register } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const PACKAGES_ROOT = resolve(import.meta.dirname, '../..');
const CAD_DIST = resolve(PACKAGES_ROOT, 'barocss-cad/dist');

let hookInstalled = false;
let framesRegistered = false;
let partsRegistered = false;

function installDistResolveHook() {
  if (hookInstalled) return;
  hookInstalled = true;
  const cadIndexUrl = pathToFileURL(resolve(CAD_DIST, 'index.js')).href;
  const cadDistBase = pathToFileURL(CAD_DIST).href.replace(/\/?$/, '/');
  const hookSource = `
    export async function resolve(specifier, context, nextResolve) {
      if (specifier === '@barocss/cad') {
        return { url: ${JSON.stringify(cadIndexUrl)}, shortCircuit: true };
      }
      if (specifier.startsWith('@barocss/cad/')) {
        const sub = specifier.slice('@barocss/cad/'.length);
        const candidates = [
          ${JSON.stringify(cadDistBase)} + sub + '/index.js',
          ${JSON.stringify(cadDistBase)} + sub + '.js',
        ];
        for (const url of candidates) {
          try { return await nextResolve(url, context); } catch {}
        }
      }
      return nextResolve(specifier, context);
    }
  `;
  register('data:text/javascript;base64,' + Buffer.from(hookSource).toString('base64'));
}

export async function ensureCadFramesPlugin() {
  const distPath = resolve(PACKAGES_ROOT, 'barocss-cad-frames/dist/index.js');
  if (!existsSync(distPath)) return null;
  installDistResolveHook();
  const mod = await import(pathToFileURL(distPath).href);
  if (!framesRegistered && typeof mod.registerCadFramesOperations === 'function') {
    mod.registerCadFramesOperations({ replace: true });
    framesRegistered = true;
  }
  return mod;
}

export async function ensureCadPartsPlugin() {
  const distPath = resolve(PACKAGES_ROOT, 'barocss-cad-parts/dist/index.js');
  if (!existsSync(distPath)) return null;
  installDistResolveHook();
  const mod = await import(pathToFileURL(distPath).href);
  if (!partsRegistered && typeof mod.registerCadPartsOperations === 'function') {
    mod.registerCadPartsOperations({ replace: true });
    partsRegistered = true;
  }
  return mod;
}
