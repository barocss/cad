// Pure-TypeScript parity checker between `commands --schemas` catalog entries
// and actually registered structured MCP tool names (#4787). Zero runtime imports.

export interface McpCatalogParityReport {
  readonly aligned: boolean;
  readonly profile: 'core' | 'full';
  readonly catalogCount: number;
  readonly registeredCount: number;
  readonly ghostInCatalog: readonly string[];
  readonly hiddenFromCatalog: readonly string[];
  readonly duplicateCatalogNames: readonly string[];
  readonly duplicateRegisteredNames: readonly string[];
}

function collectDuplicates(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const dups = new Set<string>();
  for (const name of names) {
    if (typeof name !== 'string' || name.length === 0) {
      throw new RangeError('tool name must be a non-empty string');
    }
    if (seen.has(name)) {
      dups.add(name);
    } else {
      seen.add(name);
    }
  }
  return [...dups].sort((a, b) => a.localeCompare(b));
}

/**
 * Checks whether the advertised catalog tool names match the actually registered
 * structured MCP dispatcher tool names for the given profile.
 */
export function checkMcpCatalogParity(
  catalogToolNames: readonly string[],
  registeredToolNames: readonly string[],
  profile: 'core' | 'full' = 'full',
): McpCatalogParityReport {
  if (!Array.isArray(catalogToolNames) || !Array.isArray(registeredToolNames)) {
    throw new RangeError('catalogToolNames and registeredToolNames must be arrays');
  }

  const duplicateCatalogNames = collectDuplicates(catalogToolNames);
  const duplicateRegisteredNames = collectDuplicates(registeredToolNames);

  const catalogSet = new Set(catalogToolNames);
  const registeredSet = new Set(registeredToolNames);

  const ghostInCatalog = [...catalogSet]
    .filter((name) => !registeredSet.has(name))
    .sort((a, b) => a.localeCompare(b));
  const hiddenFromCatalog = [...registeredSet]
    .filter((name) => !catalogSet.has(name))
    .sort((a, b) => a.localeCompare(b));

  const aligned =
    ghostInCatalog.length === 0 &&
    hiddenFromCatalog.length === 0 &&
    duplicateCatalogNames.length === 0 &&
    duplicateRegisteredNames.length === 0;

  return {
    aligned,
    profile,
    catalogCount: catalogSet.size,
    registeredCount: registeredSet.size,
    ghostInCatalog,
    hiddenFromCatalog,
    duplicateCatalogNames,
    duplicateRegisteredNames,
  };
}

/**
 * Throws a descriptive Error when the MCP catalog and registered dispatcher diverge.
 */
export function assertMcpCatalogParity(
  catalogToolNames: readonly string[],
  registeredToolNames: readonly string[],
  profile: 'core' | 'full' = 'full',
): McpCatalogParityReport {
  const report = checkMcpCatalogParity(catalogToolNames, registeredToolNames, profile);
  if (!report.aligned) {
    const parts: string[] = [];
    if (report.ghostInCatalog.length > 0) {
      parts.push(`ghostInCatalog=[${report.ghostInCatalog.join(', ')}]`);
    }
    if (report.hiddenFromCatalog.length > 0) {
      parts.push(`hiddenFromCatalog=[${report.hiddenFromCatalog.join(', ')}]`);
    }
    if (report.duplicateCatalogNames.length > 0) {
      parts.push(`duplicateCatalog=[${report.duplicateCatalogNames.join(', ')}]`);
    }
    if (report.duplicateRegisteredNames.length > 0) {
      parts.push(`duplicateRegistered=[${report.duplicateRegisteredNames.join(', ')}]`);
    }
    throw new Error(`MCP catalog parity failed (${profile}): ${parts.join('; ')}`);
  }
  return report;
}
