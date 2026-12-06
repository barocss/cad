// Lazy-only runtime facade for agent tool execution, proposal merging, spec checking, and browser proposals.
// Never statically import this module from startup code so Rolldown can tree-shake `@barocss/cad-model/chat`
// and keep tool definitions, physics, and drawing checkers out of the initial startup bundle.
export {
  acceptProposal,
  changedDuring,
  checkSpec,
  mergeTurn,
  proposeBrowserBox,
  proposeBrowserBoxDepth,
  proposeBrowserBoxHeight,
  proposeBrowserBoxWidth,
  proposeBrowserClosedShell,
  proposeBrowserCylinder,
  proposeBrowserExtrude,
  proposeBrowserHole,
  requirementEvidenceOf,
  runTool,
} from '@barocss/cad-model/chat';
