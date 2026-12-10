/**
 * Starter sample shop catalogs & zero-dead-end domain launch helpers (#1947).
 *
 * Every starter row is explicitly flagged `estimate: true` with its reference standard
 * so documents stay honest and never claim vendor-certified dimensions without user review.
 * Loading happens only on an explicit user click (in the Library panel or a prerequisite notice).
 */
import type { Command, Ctx } from '@barocss/cad-model/app';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { editBearingRows } from '@barocss/cad-model/engine';
import { editConnectorRows } from '@barocss/cad-model/engine';
import { editDriveRows } from '@barocss/cad-model/engine';
import { editORingRows } from '@barocss/cad-model/engine';
import { editRingRows } from '@barocss/cad-model/engine';
import sizesSample from '@barocss/cad-model/samples/rows/fastener-sizes.json';
import mountsSample from '@barocss/cad-model/samples/rows/mounts.json';
import { loadShopFile, sampleFile } from './sizesFile';

export type StarterCatalogKind =
  | 'fastener-sizes'
  | 'mounts'
  | 'bearings'
  | 'orings'
  | 'drives'
  | 'connectors'
  | 'rings';

export const STARTER_BEARING_ROWS = [
  { id: '608', designation: '608', bore: 8, outside: 22, width: 7, chamfer: 0.3, daMin: 10, daMax: 12, raMax: 0.3, estimate: true },
  { id: '6204', designation: '6204', bore: 20, outside: 47, width: 14, chamfer: 1.0, daMin: 25, daMax: 26.5, raMax: 1.0, estimate: true },
  { id: '6205', designation: '6205', bore: 25, outside: 52, width: 15, chamfer: 1.0, daMin: 30, daMax: 32, raMax: 1.0, estimate: true },
] as const;

export const STARTER_ORING_ROWS = [
  { id: '012', dash: 'AS568-012', insideDiameter: 9.25, crossSection: 1.78, estimate: true },
  { id: '112', dash: 'AS568-112', insideDiameter: 12.37, crossSection: 2.62, estimate: true },
  { id: '214', dash: 'AS568-214', insideDiameter: 24.99, crossSection: 3.53, estimate: true },
] as const;

export const STARTER_DRIVE_ROWS = [
  { kind: 'chain', id: 'ansi-40', pitch: 12.7, rollerDiameter: 8.51, innerWidth: 7.75, plateHeight: 11.8, estimate: true },
  { kind: 'v-belt', id: 'spz', angle: 34, datumWidth: 8.5, aboveDatum: 2.0, belowDatum: 9.0, spacing: 12, edge: 8, thickness: 8, estimate: true },
  { kind: 'flat-belt', id: 'flat-40', width: 40, thickness: 3, estimate: true },
  { kind: 'coupling', id: 'jaw-40', type: 'jaw coupling', bore: [12, 16], outside: 36, length: 44, estimate: true },
] as const;

export const STARTER_CONNECTOR_ROWS = [
  {
    id: 'usb-c',
    name: 'USB-C receptacle',
    opening: { shape: 'stadium', width: 8.34, height: 2.56, depth: 6.2 },
    body: { shape: 'stadium', width: 8.25, height: 2.4, length: 6.51 },
    keepOut: { margin: 1, depth: 15 },
    estimate: true,
  },
  {
    id: 'rj45',
    name: 'RJ45 modular jack',
    opening: { shape: 'rect', width: 16.2, height: 13.8, depth: 16.0 },
    body: { shape: 'rect', width: 15.8, height: 13.4, length: 16.5 },
    keepOut: { margin: 1.5, depth: 20 },
    estimate: true,
  },
] as const;

export const STARTER_RING_ROWS = [
  { id: 'din471-12', designation: 'DIN 471-12', shaftDiameter: 12, grooveDiameter: 11.5, grooveWidth: 1.1, estimate: true },
  { id: 'din471-20', designation: 'DIN 471-20', shaftDiameter: 20, grooveDiameter: 19.0, grooveWidth: 1.3, estimate: true },
  { id: 'din471-25', designation: 'DIN 471-25', shaftDiameter: 25, grooveDiameter: 23.9, grooveWidth: 1.3, estimate: true },
] as const;

export const STARTER_CATALOG_LABELS: Readonly<Record<StarterCatalogKind, string>> = {
  'fastener-sizes': 'sample fastener sizes',
  mounts: 'sample mounts',
  bearings: 'sample bearings',
  orings: 'sample O-rings',
  drives: 'sample drives',
  connectors: 'sample connectors',
  rings: 'sample retaining rings',
};

export function loadStarterCatalogKind(
  doc: StudioDoc,
  kind: StarterCatalogKind,
): { doc: StudioDoc } | { error: string } {
  switch (kind) {
    case 'fastener-sizes':
      return loadShopFile(doc, 'fastener-sizes', sampleFile('fastener-sizes'), JSON.stringify(sizesSample));
    case 'mounts':
      return loadShopFile(doc, 'mounts', sampleFile('mounts'), JSON.stringify(mountsSample));
    case 'bearings':
      return editBearingRows(doc, [...STARTER_BEARING_ROWS]);
    case 'orings':
      return editORingRows(doc, [...STARTER_ORING_ROWS]);
    case 'drives':
      return editDriveRows(doc, [...STARTER_DRIVE_ROWS]);
    case 'connectors':
      return editConnectorRows(doc, [...STARTER_CONNECTOR_ROWS]);
    case 'rings':
      return editRingRows(doc, [...STARTER_RING_ROWS]);
  }
}

export function missingStarterCatalogKinds(doc: StudioDoc): StarterCatalogKind[] {
  const missing: StarterCatalogKind[] = [];
  if (!(doc.fastenerSizes?.rows?.length)) missing.push('fastener-sizes');
  if (!(doc.mounts?.rows?.length)) missing.push('mounts');
  if (!(doc.bearings?.rows?.length)) missing.push('bearings');
  if (!(doc.orings?.rows?.length)) missing.push('orings');
  if (!(doc.drives?.rows?.length)) missing.push('drives');
  if (!(doc.connectors?.rows?.length)) missing.push('connectors');
  if (!(doc.rings?.rows?.length)) missing.push('rings');
  return missing;
}

export function loadAllStarterCatalogs(doc: StudioDoc): { doc: StudioDoc; loaded: StarterCatalogKind[] } | { error: string } {
  let next = doc;
  const loaded: StarterCatalogKind[] = [];
  for (const kind of missingStarterCatalogKinds(doc)) {
    const res = loadStarterCatalogKind(next, kind);
    if ('error' in res) return res;
    next = res.doc;
    loaded.push(kind);
  }
  return { doc: next, loaded };
}

/** Map a catalog-gated modeling command ID to the starter catalog it requires. */
export function catalogKindForCommand(commandId: string): StarterCatalogKind | null {
  switch (commandId) {
    case 'fastener': return 'fastener-sizes';
    case 'mount': return 'mounts';
    case 'bearing': return 'bearings';
    case 'oring-gland': return 'orings';
    case 'connector': return 'connectors';
    case 'pulley':
    case 'sprocket':
    case 'coupling':
    case 'belt-drive':
      return 'drives';
    case 'retaining-ring': return 'rings';
    default: return null;
  }
}

export interface DomainStarterAction {
  readonly commandId: string;
  readonly label: string;
}

const MOUNT_ROWS_REQUIRED = {
  ok: false as const,
  reason: 'Load your mount rows first (Library panel, MOUNTS): none is built in.',
};
const STARTER_SHEET_PROFILE: DomainStarterAction = { commandId: 'sheet-profile', label: 'Create Sheet profile' };
const STARTER_SUBD_BOX: DomainStarterAction = { commandId: 'subd-box', label: 'Create SubD box' };
const STARTER_HOLLOW: DomainStarterAction = { commandId: 'hollow', label: 'Hollow part first' };
const STARTER_FRAME: DomainStarterAction = { commandId: 'frame', label: 'Create Frame first' };
const STARTER_SHAFT: DomainStarterAction = { commandId: 'shaft', label: 'Create Shaft first' };

/** Studio-level command availability, adding library gating for Mount so the ribbon and 1-click starter catalog match Bearing/Drives/Fastener. */
export function studioCommandAvailability(cmd: Command, ctx: Ctx): { ok: true } | { ok: false; reason: string } {
  if (cmd.id === 'mount' && !(ctx.doc.mounts?.rows?.length)) {
    return MOUNT_ROWS_REQUIRED;
  }
  return cmd.available(ctx);
}

/** Map a blocked cross-domain command to a 1-click starter command that creates its required base body. */
export function starterCommandForPrereq(commandId: string, rawReason: string, doc?: StudioDoc): DomainStarterAction | null {
  const lower = rawReason.toLowerCase();
  if (
    (commandId === 'sheet-flange' || commandId === 'sheet-bend' || commandId === 'sheet-hem' || commandId === 'sheet-jog' || commandId === 'sheet-path-flange' || commandId === 'sheet-gusset' || commandId === 'sheet-corner-relief'
      || commandId === 'sheet-bead' || commandId === 'sheet-louver' || commandId === 'sheet-dimple' || commandId === 'sheet-perforate')
    && /\bsheet\b/.test(lower)
  ) {
    return STARTER_SHEET_PROFILE;
  }
  if (commandId === 'subd-edit' && /\bsubd\b/.test(lower)) {
    return STARTER_SUBD_BOX;
  }
  if (commandId === 'lattice' && /\bhollow\b/.test(lower)) {
    return STARTER_HOLLOW;
  }
  if ((commandId === 'gusset' || commandId === 'end-cap' || commandId === 'weld-bead') && /\bframe\b/.test(lower)) {
    return STARTER_FRAME;
  }
  if (
    (commandId === 'key' || commandId === 'retaining-ring' || commandId === 'pin')
    && /\bshaft\b/.test(lower)
    && !/\bhas no\b/.test(lower)
    && !(doc?.nodes.some(n => n.kind === 'shaft' && !n.suppressed))
  ) {
    return STARTER_SHAFT;
  }
  return null;
}
