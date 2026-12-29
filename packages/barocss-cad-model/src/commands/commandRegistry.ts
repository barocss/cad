import { CadCommandRegistry } from './commandRegistryTypesAndHelpers';
import { registerBuiltInCadCommands } from './commandRegistryDomainSpecs';
export { type CadCommandSideEffects, type CadCommandCategory, type CadCommandJsonSchemaProperty, type CadCommandJsonSchema, type CadCommandValidationIssue, type CadCommandValidationResult, type CadCommandRefusal, type CadCommandArtifact, type CadCommandContext, type CadCommandExecutionResult, type CadCommandDefinition, type CadCommandMetadata, commandLevenshteinDistance, suggestClosestIdentifier, validateCommandParams, CadCommandRegistry } from './commandRegistryTypesAndHelpers';
export { registerBuiltInCadCommands } from './commandRegistryDomainSpecs';
export * from './autonomyPolicy';

/** Create a fresh `CadCommandRegistry` preloaded with all built-in CAD commands. */
export function createDefaultCadCommandRegistry(): CadCommandRegistry {
  const reg = new CadCommandRegistry();
  registerBuiltInCadCommands(reg);
  return reg;
}

/** Shared singleton `CadCommandRegistry` used across Studio UI, MCP, CLI, and JSON scripts. */
export const cadCommandRegistry: CadCommandRegistry = createDefaultCadCommandRegistry();
