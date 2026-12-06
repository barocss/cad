// Lazy-only runtime facade for DFM printability checks and deterministic quick-fix application.
// Never statically import this module from startup code so Rolldown can split it cleanly out of the initial bundle.
export {
  applyDfmFixProposal,
  extractDfmSpatialPins,
  printability,
} from '@barocss/cad-model/mfg';
