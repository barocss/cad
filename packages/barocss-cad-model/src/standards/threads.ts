// Standard thread designation parser & SSOT catalog surface for @barocss/cad-model (#3858).
// Delegates core analytic thread math and catalog SSOT to @barocss/cad (`features/thread-standards.ts`).
export {
  THREAD_CATALOG,
  listThreadCatalog,
  lookupThreadCatalog,
  parseThreadDesignation,
  checkCosmeticThreadDiameter,
  formatThreadCallout,
  compute60DegPitchDiameterMM,
  compute60DegInternalMinorDiameterMM,
  compute60DegExternalMinorDiameterMM,
  compute55DegPitchDiameterMM,
  compute55DegMinorDiameterMM,
  type ThreadStandardSeries,
  type ThreadHand,
  type ThreadMode,
  type ThreadCalloutStandard,
  type ThreadCatalogEntry,
  type ParsedThreadDesignation,
  type ThreadDesignationParseResult,
  type CosmeticThreadWarningCode,
  type CosmeticThreadWarning,
  type CadPartCosmeticThread,
} from '@barocss/cad';
import type { StdSource } from './provenance';

/** Provenance metadata for the standard screw & pipe thread SSOT catalog. */
export const THREAD_CATALOG_SOURCES: readonly StdSource[] = Object.freeze([
  {
    id: 'STD-ISO-261-262',
    kind: 'standard',
    where: 'ISO 261 / ISO 262 / ISO 68-1 nominal metric coarse & fine thread diameters, pitches, and 60° analytic pitch/minor formulas',
    licence: 'facts',
  },
  {
    id: 'STD-ASME-B1.1',
    kind: 'standard',
    where: 'ASME B1.1 nominal Unified Inch Screw Threads (UNC/UNF) converted to mm at exact 25.4 mm/in',
    licence: 'facts',
  },
  {
    id: 'STD-ISO-228-7',
    kind: 'standard',
    where: 'ISO 228-1 (BSPP / G) and ISO 7-1 (BSPT / R / Rc) 55° Whitworth pipe thread nominal sizes and TPI',
    licence: 'facts',
  },
  {
    id: 'STD-ASME-B1.20.1',
    kind: 'standard',
    where: 'ASME B1.20.1 National Pipe Taper (NPT) 60° nominal sizes and TPI converted to mm at exact 25.4 mm/in',
    licence: 'facts',
  },
]);
