import { bodyName, lookOf } from './bodies';
import { bodyPrintFace } from './printFace';
import { assessDocumentPrintFacePlacement } from './printFacePlacement';
import type { PrintFaceGroupAssessment } from '../print/printFacePlacement';
import { lookKey } from '../doc/lookKey';
import { printerProfile, type PrinterProfile } from '../doc/materials';
import type { StudioDoc } from '../doc/types';
import { madeBodies } from '../engine/elements';
import type { BodyResult } from '../engine/evaluate';
import { normalizePrintVector, printBedTransformOf, printFaceDirection } from '../engine/printBed';
import type { Vec3 } from '../engine/vec3';
import type { ThreeMfObjectsMode } from '../print/export3mf';
import { fitsBed } from '../print/splitBed';

export type PrintScopeEntryStatus = 'included' | 'hidden-excluded' | 'bought-excluded' | 'empty-mesh';
export type PrintPlacementValidity = 'valid' | 'pending';
export type PrintBedFitStatus = 'pending' | 'no-printer' | 'no-geometry' | 'fits' | 'exceeds';

export interface PrintScopeBodyStatus {
  readonly key: string;
  readonly lookKey: string;
  readonly name: string;
  readonly status: PrintScopeEntryStatus;
  readonly hasPrintFace: boolean;
  readonly printFaceName?: string;
  readonly boundsMm?: readonly [number, number, number];
  readonly fitsBed?: boolean;
  readonly maxExcessMm?: number;
}

export interface PrintBedPlacementAssessment {
  readonly validity: PrintPlacementValidity;
  readonly objectsMode: ThreeMfObjectsMode;
  readonly effectiveDirection: Vec3;
  readonly directionSource: 'print-face' | 'doc-print' | 'default-z';
  readonly printer: PrinterProfile | null;
  readonly bedFitStatus: PrintBedFitStatus;
  readonly bedFitMessage: string;
  readonly groupExtentsMm?: readonly [number, number, number];
  readonly groupFitsBed?: boolean;
  readonly scopeSummary: string;
  readonly scopeBodies: readonly PrintScopeBodyStatus[];
  readonly excludedPlacedInstances: number;
  readonly facePlacement: PrintFaceGroupAssessment | null;
}

function formatMm(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function formatExtents(ext: readonly [number, number, number]): string {
  return `${formatMm(ext[0])} × ${formatMm(ext[1])} × ${formatMm(ext[2])} mm`;
}

function bedExtentsAlong(
  positionsList: readonly ArrayLike<number>[],
  direction: readonly number[],
): readonly [number, number, number] | undefined {
  if (!positionsList.some(p => p.length > 0)) return undefined;
  const { bounds } = printBedTransformOf(positionsList, direction);
  return [
    Math.max(0, bounds.max[0] - bounds.min[0]),
    Math.max(0, bounds.max[1] - bounds.min[1]),
    Math.max(0, bounds.max[2] - bounds.min[2]),
  ];
}

function excessAgainstBed(
  ext: readonly [number, number, number],
  bed: readonly [number, number, number],
): { readonly fits: boolean; readonly maxExcessMm: number } {
  const fits = fitsBed(ext, 2, bed);
  if (fits) return { fits: true, maxExcessMm: 0 };
  const flat = [Math.max(ext[0], ext[1]), Math.min(ext[0], ext[1])];
  const bedFlat = [Math.max(bed[0], bed[1]), Math.min(bed[0], bed[1])];
  const overX = Math.max(0, flat[0] - bedFlat[0]);
  const overY = Math.max(0, flat[1] - bedFlat[1]);
  const overZ = Math.max(0, ext[2] - bed[2]);
  return { fits: false, maxExcessMm: Math.max(overX, overY, overZ) };
}

function formatScopeClause(label: string, items: readonly PrintScopeBodyStatus[]): string {
  if (!items.length) return '';
  const names = items.slice(0, 4).map(x => x.name).join(', ');
  const more = items.length > 4 ? ` +${items.length - 4}` : '';
  return `${items.length} ${label} (${names}${more})`;
}

/**
 * Assess checked print scope, active printer bed fit, and Print Face seating for the current
 * document, evaluated bodies, grouping mode (`'body'` vs `'component'`), and freshness state.
 */
export function assessDocumentPrintBedPlacement(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  options: {
    readonly objects?: ThreeMfObjectsMode;
    readonly printers?: readonly PrinterProfile[];
    readonly fresh?: boolean;
    readonly busy?: boolean;
  } = {},
): PrintBedPlacementAssessment {
  const objectsMode: ThreeMfObjectsMode = options.objects ?? 'body';
  const fresh = options.fresh ?? true;
  const busy = options.busy ?? false;
  const printer = printerProfile(doc.printer, options.printers) ?? null;
  const excludedPlacedInstances = (doc.instances ?? []).filter(i => !i.hidden).length;
  const docDir = doc.print?.direction ? normalizePrintVector(doc.print.direction) : null;
  const defaultDir: Vec3 = docDir ?? [0, 0, 1];

  if (!fresh || busy) {
    return {
      validity: 'pending',
      objectsMode,
      effectiveDirection: defaultDir,
      directionSource: docDir ? 'doc-print' : 'default-z',
      printer,
      bedFitStatus: 'pending',
      bedFitMessage: printer
        ? `Pending · waiting for current model geometry before rechecking ${printer.label} (${formatExtents(printer.buildVolume)}).`
        : 'Pending · waiting for current model geometry before checking print placement.',
      scopeSummary: `Pending · recalculating ${objectsMode === 'component' ? 'component group' : 'per-body'} scope for current geometry.`,
      scopeBodies: [],
      excludedPlacedInstances,
      facePlacement: null,
    };
  }

  const madeSet = new Set(madeBodies(doc.nodes, bodies));
  const facePlacement = assessDocumentPrintFacePlacement(doc, bodies, { objects: objectsMode });
  const faceDir = facePlacement.direction ? normalizePrintVector(facePlacement.direction) : null;
  const effectiveDirection: Vec3 = faceDir ?? docDir ?? [0, 0, 1];
  const directionSource: PrintBedPlacementAssessment['directionSource'] = faceDir
    ? 'print-face'
    : docDir
      ? 'doc-print'
      : 'default-z';

  const scopeBodies: PrintScopeBodyStatus[] = [];
  const includedBodies: BodyResult[] = [];
  for (const body of bodies) {
    const lKey = lookKey(doc.nodes, body);
    const look = lookOf(doc, body);
    const name = bodyName(doc, body);
    const pf = bodyPrintFace(doc, body);
    const hasMesh = body.mesh.positions.length > 0 && body.mesh.indices.length > 0;
    let status: PrintScopeEntryStatus;
    if (!madeSet.has(body)) status = 'bought-excluded';
    else if (look.hidden) status = 'hidden-excluded';
    else if (!hasMesh) status = 'empty-mesh';
    else {
      status = 'included';
      includedBodies.push(body);
    }

    let boundsMm: readonly [number, number, number] | undefined;
    let fitsBody: boolean | undefined;
    let maxExcessMm: number | undefined;
    if (status === 'included') {
      const bodyDir = objectsMode === 'body' && pf
        ? printFaceDirection(pf.normal)
        : effectiveDirection;
      boundsMm = bedExtentsAlong([body.mesh.positions], bodyDir);
      if (printer && boundsMm) {
        const res = excessAgainstBed(boundsMm, printer.buildVolume);
        fitsBody = res.fits;
        if (!res.fits) maxExcessMm = res.maxExcessMm;
      }
    }

    scopeBodies.push({
      key: body.key,
      lookKey: lKey,
      name,
      status,
      hasPrintFace: Boolean(pf),
      ...(pf ? { printFaceName: pf.face } : {}),
      ...(boundsMm ? { boundsMm } : {}),
      ...(fitsBody !== undefined ? { fitsBed: fitsBody } : {}),
      ...(maxExcessMm !== undefined ? { maxExcessMm } : {}),
    });
  }

  const includedEntries = scopeBodies.filter(b => b.status === 'included');
  const hiddenEntries = scopeBodies.filter(b => b.status === 'hidden-excluded');
  const boughtEntries = scopeBodies.filter(b => b.status === 'bought-excluded');
  const emptyEntries = scopeBodies.filter(b => b.status === 'empty-mesh');

  const excludedParts = [
    formatScopeClause('hidden (excluded)', hiddenEntries),
    formatScopeClause('bought (excluded)', boughtEntries),
    formatScopeClause('empty (excluded)', emptyEntries),
    excludedPlacedInstances > 0
      ? `${excludedPlacedInstances} placed part${excludedPlacedInstances === 1 ? '' : 's'} (excluded)`
      : '',
  ].filter(Boolean);

  const modeLabel = objectsMode === 'component' ? 'Component group' : 'Per body';
  const checkedClause = includedEntries.length
    ? formatScopeClause(`visible made ${includedEntries.length === 1 ? 'body' : 'bodies'}`, includedEntries)
    : '0 visible made bodies';
  const scopeSummary = `Checked: ${checkedClause}${excludedParts.length ? `; excluded: ${excludedParts.join(', ')}` : ''} · Mode: ${modeLabel}`;

  const groupExtentsMm = objectsMode === 'component' && includedBodies.length > 0
    ? bedExtentsAlong(includedBodies.map(b => b.mesh.positions), effectiveDirection)
    : undefined;
  const groupFit = printer && groupExtentsMm
    ? excessAgainstBed(groupExtentsMm, printer.buildVolume)
    : undefined;

  let bedFitStatus: PrintBedFitStatus;
  let bedFitMessage: string;

  if (!printer) {
    bedFitStatus = 'no-printer';
    bedFitMessage = doc.printer
      ? `Printer "${doc.printer}" is unavailable; choose or add a printer to check bed fit.`
      : 'No printer chosen. Select or add a printer to check bed fit.';
  } else if (!includedEntries.length) {
    bedFitStatus = 'no-geometry';
    bedFitMessage = `No visible made solid bodies to check against ${printer.label} (${formatExtents(printer.buildVolume)}).`;
  } else if (objectsMode === 'component' && groupExtentsMm && groupFit) {
    if (groupFit.fits) {
      bedFitStatus = 'fits';
      bedFitMessage = `Group (${formatExtents(groupExtentsMm)}) fits ${printer.label} (${formatExtents(printer.buildVolume)}).`;
    } else {
      bedFitStatus = 'exceeds';
      bedFitMessage = `Group (${formatExtents(groupExtentsMm)}) exceeds ${printer.label} (${formatExtents(printer.buildVolume)}) by +${formatMm(groupFit.maxExcessMm)} mm.`;
    }
  } else {
    const failing = includedEntries.filter(b => b.fitsBed === false);
    if (!failing.length) {
      bedFitStatus = 'fits';
      bedFitMessage = includedEntries.length === 1 && includedEntries[0].boundsMm
        ? `${includedEntries[0].name} (${formatExtents(includedEntries[0].boundsMm)}) fits ${printer.label} (${formatExtents(printer.buildVolume)}).`
        : `All ${includedEntries.length} bodies fit ${printer.label} (${formatExtents(printer.buildVolume)}).`;
    } else {
      bedFitStatus = 'exceeds';
      const detail = failing
        .slice(0, 3)
        .map(b => `${b.name} (${b.boundsMm ? formatExtents(b.boundsMm) : '?'}, +${formatMm(b.maxExcessMm ?? 0)} mm)`)
        .join(', ');
      bedFitMessage = `Exceeds ${printer.label} (${formatExtents(printer.buildVolume)}): ${detail}${failing.length > 3 ? ` +${failing.length - 3} more` : ''}.`;
    }
  }

  return {
    validity: 'valid',
    objectsMode,
    effectiveDirection,
    directionSource,
    printer,
    bedFitStatus,
    bedFitMessage,
    ...(groupExtentsMm ? { groupExtentsMm } : {}),
    ...(groupFit ? { groupFitsBed: groupFit.fits } : {}),
    scopeSummary,
    scopeBodies,
    excludedPlacedInstances,
    facePlacement,
  };
}
