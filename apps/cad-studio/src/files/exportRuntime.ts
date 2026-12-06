// Lazy-only runtime facade for export-only quote packaging, 3MF writing, and STL transforms.
// Never statically import this module from startup code so `@barocss/cad-model/engine`,
// `@barocss/cad-model/mfg`, and `@barocss/cad` stay fully tree-shakeable.
export { encodeBinaryStl, transformStlPositions } from '@barocss/cad';
export { evaluateDoc } from '@barocss/cad-model/engine';
export {
  assessPartBodiesPrintFacePlacement,
  isPngBytes,
  meshToNamedFaceAsciiStl,
  quotePackage,
  renderFallbackThreeMfThumbnail,
  threeMfModelOf,
  write3mf,
} from '@barocss/cad-model/mfg';
