// Pure Tier-0 cut-list table formatting helpers extracted from `app/cutList.ts` (#4852 Phase 0).
import type { CutList } from '@barocss/cad-frames';
import type { TableContent } from '../doc/tableTypes';

export interface CutListPlateItem {
  readonly key: string;
  readonly name: string;
  readonly kind: 'end-cap' | 'gusset';
  readonly thickness: number;
  readonly area: number;
  readonly volume: number;
  readonly material: string;
  readonly density: number;
  /** Plate mass in grams (g). */
  readonly mass: number;
}

export interface CutListWeldBeadItem {
  readonly key: string;
  readonly name: string;
  readonly leg: number;
  readonly throat: number;
  readonly seamLength: number;
  /** Owned bead volume in mm³. */
  readonly volume: number;
  /** Nominal bead volume in mm³. */
  readonly nominalVolume: number;
  readonly material: string;
  readonly density: number;
  /** Weld bead mass in grams (g). */
  readonly mass: number;
}

export interface CutListMassSummary {
  /** Frame members total mass (g). */
  readonly memberMass: number;
  /** Accessory plate count (end caps + gussets). */
  readonly plateCount: number;
  /** Accessory plates total mass (g). */
  readonly plateMass: number;
  /** Weld bead body count. */
  readonly weldBeadCount: number;
  /** Weld beads total owned volume (mm³). */
  readonly weldBeadVolume: number;
  /** Weld beads total mass (g). */
  readonly weldBeadMass: number;
  /** Reconciled total mass (members + accessory plates + weld beads) in grams (g). */
  readonly totalMass: number;
  /** Reconciled total mass in grams (g). */
  readonly totalMassG: number;
  /** Reconciled total mass in kilograms (kg). */
  readonly totalMassKg: number;
}

export interface PartCutList extends CutList {
  /** Each piece's body key and its name, as the rows list them. */
  readonly names: Readonly<Record<string, string>>;
  /** The materials' densities are estimates (the library's, not the user's stock). */
  readonly densityEstimate: true;
  /** Accessory plates (end caps and gussets) attached to the frame. */
  readonly plates?: readonly CutListPlateItem[];
  /** Fillet weld bead bodies on the frame. */
  readonly weldBeads?: readonly CutListWeldBeadItem[];
  /** Reconciled mass totals across members, accessory plates, and weld beads. */
  readonly summary?: CutListMassSummary;
}

/** An end's cut as a table cell: square, `MITRE 45`, `MITRE 30 / BEVEL 10`, or what finishes it (`COPE`, `TRIM`). */
function endCell(e: CutList['rows'][number]['ends'][number]): string {
  if (e.kind === 'square' || e.kind === 'through') return 'SQUARE';
  if (e.mitre === null) return e.kind.toUpperCase();
  const r = (x: number) => String(Math.round(x * 10) / 10);
  return `${e.kind.toUpperCase()} ${r(e.mitre)}${e.bevel ? ` / BEVEL ${r(e.bevel!)}` : ''}`;
}

/**
 * A cut list as a drawing table's content (FR4b, D128; the outer lane's O49 table): a row a group — item, quantity,
 * section, material, axis length, long point, each end's cut, mass each — and notes: the totals, a length by volume
 * marked, the densities' being estimates.
 */
export function cutListTable(list: PartCutList): TableContent {
  const rows: TableContent['rows'] = list.rows.map(r => [r.item, r.quantity, `${r.section}${r.mirrored ? ' (mirrored)' : ''}`, r.material ?? list.material ?? null, r.axisLength, r.longPoint, endCell(r.ends[0]), endCell(r.ends[1]), r.mass]);
  const byVolume = list.rows.filter(r => r.fromVolume).map(r => r.item);
  const s = list.summary;
  const accessoryNotes: string[] = [];
  if (s && (s.plateCount > 0 || s.weldBeadCount > 0)) {
    const parts: string[] = [];
    if (s.plateCount > 0) parts.push(`${s.plateCount} accessory plate${s.plateCount === 1 ? '' : 's'} (${+s.plateMass.toFixed(3)} g)`);
    if (s.weldBeadCount > 0) parts.push(`${s.weldBeadCount} weld bead${s.weldBeadCount === 1 ? '' : 's'} (${+s.weldBeadMass.toFixed(3)} g, ${+s.weldBeadVolume.toFixed(1)} mm³)`);
    accessoryNotes.push(`Accessories: ${parts.join(', ')}; total mass ${+s.totalMassG.toFixed(3)} g`);
  }
  return {
    title: 'CUT LIST',
    columns: [{ key: 'item', label: 'ITEM' }, { key: 'qty', label: 'QTY' }, { key: 'section', label: 'SECTION' }, { key: 'material', label: 'MATERIAL' },
      { key: 'length', label: 'LENGTH', unit: 'mm', digits: 1 }, { key: 'long', label: 'LONG POINT', unit: 'mm', digits: 1 }, { key: 'start', label: 'START' }, { key: 'end', label: 'END' }, { key: 'mass', label: 'MASS EA', unit: 'g', digits: 3 }],
    rows,
    notes: [
      `${list.totals.quantity} pieces, ${+list.totals.axisLength.toFixed(1)} mm, ${+list.totals.mass.toFixed(3)} g`,
      ...accessoryNotes,
      ...(byVolume.length ? [`Items ${byVolume.join(', ')}: length by volume (an end coped or trimmed to a member)`] : []),
      'Masses by the materials library’s densities: estimates',
    ],
  };
}
