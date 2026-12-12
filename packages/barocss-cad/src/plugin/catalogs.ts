/**
 * External Catalog Provider & DFM Rule Pack SPI for `@barocss/cad/plugin` v2.
 *
 * Keeps core SDK packages lean while enabling pluggable external libraries:
 * - `PartCatalogProvider` (McMaster-Carr, MISUMI, TraceParts, company ERP/PLM parts)
 * - `ProfileCatalogProvider` (80/20 T-slot extrusions, Bosch Rexroth, JIS/KS/GB structural steel)
 * - `SheetBendTableProvider` (factory press-brake K-factor / bend-deduction tables)
 * - `DfmRulePack` (factory-specific manufacturability & compliance checks)
 *
 * 100% pure TypeScript with zero `node:*` imports (browser/Worker/Edge/Node-safe).
 */
import type { Brep } from '../brep/brep-core.js';

export interface CatalogRegistrationOptions {
  /** Allow replacing an existing provider registered under the same `id` (default `false`). */
  readonly replace?: boolean;
}

// ── 1. Part Catalog Provider SPI ──

export interface PartCatalogSearchFilters {
  readonly category?: string;
  readonly standard?: string;
  readonly material?: string;
  readonly limit?: number;
}

export interface PartCatalogSummary {
  readonly partId: string;
  readonly name: string;
  readonly category?: string;
  readonly standard?: string;
  readonly description?: string;
  readonly thumbnailUrl?: string;
}

export interface PartCatalogVariant {
  readonly variantId: string;
  readonly partId: string;
  readonly sku?: string;
  readonly label: string;
  readonly dimensions?: Readonly<Record<string, number | string>>;
  readonly material?: string;
  readonly massGrams?: number;
}

export interface PartCatalogResolvedItem {
  readonly variantId: string;
  readonly sku?: string;
  readonly name: string;
  readonly brep?: Brep;
  readonly stepText?: string;
  readonly operation?: Readonly<Record<string, unknown>>;
  readonly material?: string;
  readonly massGrams?: number;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface PartCatalogProvider {
  readonly id: string;
  readonly name: string;
  readonly vendor?: string;
  readonly version?: string;
  readonly description?: string;
  /** Optional hint for host caches (ms). */
  readonly cacheTtlMs?: number;
  search(
    query: string,
    filters?: PartCatalogSearchFilters,
  ): Promise<readonly PartCatalogSummary[]> | readonly PartCatalogSummary[];
  getVariants(
    partId: string,
  ): Promise<readonly PartCatalogVariant[]> | readonly PartCatalogVariant[];
  resolve(
    variantId: string,
  ): Promise<PartCatalogResolvedItem> | PartCatalogResolvedItem;
}

// ── 2. Profile Catalog Provider SPI ──

export interface ProfileCatalogFilter {
  readonly family?: string;
  readonly standard?: string;
  readonly query?: string;
}

export interface ProfileCatalogItem {
  readonly id: string;
  readonly name: string;
  readonly family: string;
  readonly standard?: string;
  readonly dimensionsMm: Readonly<Record<string, number>>;
  readonly outerLoop2d?: readonly (readonly [number, number])[];
  readonly innerLoops2d?: readonly (readonly (readonly [number, number])[])[];
  readonly areaMm2?: number;
  readonly momentOfInertiaMm4?: readonly [number, number];
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface ProfileCatalogProvider {
  readonly id: string;
  readonly name: string;
  readonly standard?: string;
  readonly version?: string;
  readonly description?: string;
  readonly cacheTtlMs?: number;
  listProfiles(
    filter?: ProfileCatalogFilter,
  ): Promise<readonly ProfileCatalogItem[]> | readonly ProfileCatalogItem[];
  getProfile(
    profileId: string,
  ): Promise<ProfileCatalogItem | null> | ProfileCatalogItem | null;
}

// ── 3. Sheet-Metal Bend Table Provider SPI ──

export interface SheetBendQuery {
  readonly material: string;
  readonly thicknessMm: number;
  readonly innerRadiusMm: number;
  readonly bendAngleDeg: number;
}

export interface SheetBendAllowanceResult {
  readonly kFactor: number;
  readonly bendAllowanceMm: number;
  readonly bendDeductionMm: number;
  readonly minInnerRadiusMm?: number;
  readonly toolingNote?: string;
}

export interface SheetBendTableProvider {
  readonly id: string;
  readonly name: string;
  readonly vendor?: string;
  readonly version?: string;
  readonly description?: string;
  readonly materials?: readonly string[];
  lookupBendAllowance(
    query: SheetBendQuery,
  ): Promise<SheetBendAllowanceResult | null> | SheetBendAllowanceResult | null;
}

// ── 4. DFM Rule Pack SPI ──

export type DfmRulePackSeverity = 'error' | 'warning' | 'info';

export interface DfmRulePackInput {
  readonly brep: Brep;
  readonly process: string;
  readonly material?: string;
  readonly quantity?: number;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface DfmRulePackFinding {
  readonly ruleId: string;
  readonly severity: DfmRulePackSeverity;
  readonly title: string;
  readonly message: string;
  readonly recommendation?: string;
  readonly faceIds?: readonly string[];
  readonly edgeIds?: readonly string[];
  readonly locationMm?: readonly [number, number, number];
  readonly measured?: number;
  readonly limit?: number;
  readonly unit?: string;
}

export interface DfmRulePack {
  readonly id: string;
  readonly name: string;
  readonly version?: string;
  readonly description?: string;
  /** Processes this rule pack applies to (e.g. `['cnc-3axis', 'injection-mold']`, or `['*']` for all). */
  readonly processes: readonly string[];
  evaluate(
    input: DfmRulePackInput,
  ): Promise<readonly DfmRulePackFinding[]> | readonly DfmRulePackFinding[];
}

// ── Internal Generic Registry Helper ──

function createProviderStore<T extends { readonly id: string; readonly name: string }>(
  label: string,
  validateExtra?: (item: T) => void,
) {
  const map = new Map<string, T>();

  const register = (item: T, options?: CatalogRegistrationOptions): (() => void) => {
    if (!item || typeof item !== 'object') {
      throw new TypeError(`${label}: provider must be an object`);
    }
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id) {
      throw new RangeError(`${label}: id must be a non-empty string`);
    }
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!name) {
      throw new RangeError(`${label}(${id}): name must be a non-empty string`);
    }
    validateExtra?.(item);
    if (map.has(id) && !options?.replace) {
      throw new RangeError(
        `${label}(${id}): provider is already registered (pass { replace: true } to override)`,
      );
    }
    map.set(id, item);
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      if (map.get(id) === item) {
        map.delete(id);
      }
    };
  };

  const unregister = (id: string): boolean => map.delete(id);
  const get = (id: string): T | undefined => map.get(id);
  const has = (id: string): boolean => map.has(id);
  const list = (): readonly T[] => Array.from(map.values());

  return { register, unregister, get, has, list };
}

const partCatalogStore = createProviderStore<PartCatalogProvider>(
  'registerPartCatalogProvider',
  (item) => {
    if (
      typeof item.search !== 'function' ||
      typeof item.getVariants !== 'function' ||
      typeof item.resolve !== 'function'
    ) {
      throw new TypeError(
        `registerPartCatalogProvider(${item.id}): search, getVariants, and resolve must be functions`,
      );
    }
  },
);

const profileCatalogStore = createProviderStore<ProfileCatalogProvider>(
  'registerProfileCatalogProvider',
  (item) => {
    if (typeof item.listProfiles !== 'function' || typeof item.getProfile !== 'function') {
      throw new TypeError(
        `registerProfileCatalogProvider(${item.id}): listProfiles and getProfile must be functions`,
      );
    }
  },
);

const sheetBendTableStore = createProviderStore<SheetBendTableProvider>(
  'registerSheetBendTableProvider',
  (item) => {
    if (typeof item.lookupBendAllowance !== 'function') {
      throw new TypeError(
        `registerSheetBendTableProvider(${item.id}): lookupBendAllowance must be a function`,
      );
    }
  },
);

const dfmRulePackStore = createProviderStore<DfmRulePack>(
  'registerDfmRulePack',
  (item) => {
    if (!Array.isArray(item.processes) || item.processes.length === 0) {
      throw new RangeError(
        `registerDfmRulePack(${item.id}): processes must be a non-empty array of process ids`,
      );
    }
    if (typeof item.evaluate !== 'function') {
      throw new TypeError(`registerDfmRulePack(${item.id}): evaluate must be a function`);
    }
  },
);

// ── Exported Registration Functions ──

export const registerPartCatalogProvider = partCatalogStore.register;
export const unregisterPartCatalogProvider = partCatalogStore.unregister;
export const getPartCatalogProvider = partCatalogStore.get;
export const listPartCatalogProviders = partCatalogStore.list;

export const registerProfileCatalogProvider = profileCatalogStore.register;
export const unregisterProfileCatalogProvider = profileCatalogStore.unregister;
export const getProfileCatalogProvider = profileCatalogStore.get;
export const listProfileCatalogProviders = profileCatalogStore.list;

export const registerSheetBendTableProvider = sheetBendTableStore.register;
export const unregisterSheetBendTableProvider = sheetBendTableStore.unregister;
export const getSheetBendTableProvider = sheetBendTableStore.get;
export const listSheetBendTableProviders = sheetBendTableStore.list;

export const registerDfmRulePack = dfmRulePackStore.register;
export const unregisterDfmRulePack = dfmRulePackStore.unregister;
export const getDfmRulePack = dfmRulePackStore.get;

export function listDfmRulePacks(process?: string): readonly DfmRulePack[] {
  const all = dfmRulePackStore.list();
  if (!process) return all;
  return all.filter((pack) => pack.processes.includes('*') || pack.processes.includes(process));
}
