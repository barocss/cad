// The tests' @barocss/cad (G18): CAD's built entry, as a consumer of the packed package gets it — the GPU bundle keeps
// CAD external (REVIEW G9), and in the workspace its name resolves to CAD's TypeScript sources, which Node does not
// load. `node --import ./tests/cad-dist.mjs --test …` (package.json's test scripts); `pnpm build:library` in
// packages/barocss-cad first.
import { registerHooks } from 'node:module';

const cadDist = new URL('../../barocss-cad/dist/', import.meta.url);
const caeEntry = new URL('../../barocss-cad-cae/dist/index.js', import.meta.url).href;
const CAD_SUBPATHS = Object.freeze({
  '@barocss/cad': new URL('index.js', cadDist).href,
  '@barocss/cad/api': new URL('api/index.js', cadDist).href,
  '@barocss/cad/brep': new URL('brep/index.js', cadDist).href,
  '@barocss/cad/io': new URL('io/index.js', cadDist).href,
  '@barocss/cad/mesh': new URL('mesh/index.js', cadDist).href,
  '@barocss/cad/plugin': new URL('plugin/index.js', cadDist).href,
  '@barocss/cad/worker': new URL('worker/index.js', cadDist).href,
});
registerHooks({
  resolve(specifier, context, next) {
    if (Object.hasOwn(CAD_SUBPATHS, specifier)) return { url: CAD_SUBPATHS[specifier], shortCircuit: true };
    if (specifier === '@barocss/cad-cae') return { url: caeEntry, shortCircuit: true };
    return next(specifier, context);
  },
});
