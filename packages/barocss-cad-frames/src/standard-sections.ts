// Standard ISO/EN (IPE, HEA, SHS, RHS, CHS) and AISC (W, HSS) Structural Section Tables (#3363).
// Every table is deeply frozen, cites its published standard, and validates cleanly through
// `sectionTableProblem(table) === null` and `frameSection(lookupSection(table, size).spec)`.
import type { FrameSectionSpec } from './frame-section.js';
import { lookupSection, type SectionTable, type SectionTableRow } from './section-table.js';

function freezeTable(table: SectionTable): SectionTable {
  return Object.freeze({
    ...table,
    rows: Object.freeze(table.rows.map(row => Object.freeze({ ...row }))),
  });
}

// ---------------------------------------------------------------------------
// European EN 10365:2017 Parallel-Flange Beams (IPE & HEA, mm)
// ---------------------------------------------------------------------------

/** EN 10365:2017 European I-beams (IPE80 – IPE300, mm). */
export const EN_IPE_SECTIONS: SectionTable = freezeTable({
  id: 'en-ipe',
  kind: 'i-beam',
  label: 'EN 10365 IPE Beams',
  source: 'EN 10365:2017 nominal dimensions (mm)',
  rows: [
    { size: 'IPE80', height: 80, width: 46, web: 3.8, flange: 5.2, rootRadius: 5, toeRadius: 0, flangeSlope: 0 },
    { size: 'IPE100', height: 100, width: 55, web: 4.1, flange: 5.7, rootRadius: 7, toeRadius: 0, flangeSlope: 0 },
    { size: 'IPE120', height: 120, width: 64, web: 4.4, flange: 6.3, rootRadius: 7, toeRadius: 0, flangeSlope: 0 },
    { size: 'IPE140', height: 140, width: 73, web: 4.7, flange: 6.9, rootRadius: 7, toeRadius: 0, flangeSlope: 0 },
    { size: 'IPE160', height: 160, width: 82, web: 5.0, flange: 7.4, rootRadius: 9, toeRadius: 0, flangeSlope: 0 },
    { size: 'IPE180', height: 180, width: 91, web: 5.3, flange: 8.0, rootRadius: 9, toeRadius: 0, flangeSlope: 0 },
    { size: 'IPE200', height: 200, width: 100, web: 5.6, flange: 8.5, rootRadius: 12, toeRadius: 0, flangeSlope: 0 },
    { size: 'IPE240', height: 240, width: 120, web: 6.2, flange: 9.8, rootRadius: 15, toeRadius: 0, flangeSlope: 0 },
    { size: 'IPE300', height: 300, width: 150, web: 7.1, flange: 10.7, rootRadius: 15, toeRadius: 0, flangeSlope: 0 },
  ],
});

/** EN 10365:2017 European Wide-Flange H-beams (HEA100 – HEA300, mm). */
export const EN_HEA_SECTIONS: SectionTable = freezeTable({
  id: 'en-hea',
  kind: 'i-beam',
  label: 'EN 10365 HEA Wide-Flange Beams',
  source: 'EN 10365:2017 nominal dimensions (mm)',
  rows: [
    { size: 'HEA100', height: 96, width: 100, web: 5.0, flange: 8.0, rootRadius: 12, toeRadius: 0, flangeSlope: 0 },
    { size: 'HEA120', height: 114, width: 120, web: 5.0, flange: 8.0, rootRadius: 12, toeRadius: 0, flangeSlope: 0 },
    { size: 'HEA140', height: 133, width: 140, web: 5.5, flange: 8.5, rootRadius: 12, toeRadius: 0, flangeSlope: 0 },
    { size: 'HEA160', height: 152, width: 160, web: 6.0, flange: 9.0, rootRadius: 15, toeRadius: 0, flangeSlope: 0 },
    { size: 'HEA180', height: 171, width: 180, web: 6.0, flange: 9.5, rootRadius: 15, toeRadius: 0, flangeSlope: 0 },
    { size: 'HEA200', height: 190, width: 200, web: 6.5, flange: 10.0, rootRadius: 18, toeRadius: 0, flangeSlope: 0 },
    { size: 'HEA240', height: 230, width: 240, web: 7.5, flange: 12.0, rootRadius: 21, toeRadius: 0, flangeSlope: 0 },
    { size: 'HEA300', height: 290, width: 300, web: 8.5, flange: 14.0, rootRadius: 27, toeRadius: 0, flangeSlope: 0 },
  ],
});

// ---------------------------------------------------------------------------
// European EN 10219-2:2019 Cold-Formed Structural Hollow Sections (SHS, RHS, CHS)
// ---------------------------------------------------------------------------

/** EN 10219-2:2019 Square Hollow Sections (SHS, mm; ro = 2t, ri = t). */
export const EN_SHS_SECTIONS: SectionTable = freezeTable({
  id: 'en-shs',
  kind: 'rect-tube',
  label: 'EN 10219 Square Hollow Sections (SHS)',
  source: 'EN 10219-2:2019 nominal dimensions (mm)',
  rows: [
    { size: 'SHS 40x40x3', width: 40, height: 40, wall: 3, outerRadius: 6, innerRadius: 3 },
    { size: 'SHS 50x50x3', width: 50, height: 50, wall: 3, outerRadius: 6, innerRadius: 3 },
    { size: 'SHS 50x50x4', width: 50, height: 50, wall: 4, outerRadius: 8, innerRadius: 4 },
    { size: 'SHS 60x60x3', width: 60, height: 60, wall: 3, outerRadius: 6, innerRadius: 3 },
    { size: 'SHS 60x60x4', width: 60, height: 60, wall: 4, outerRadius: 8, innerRadius: 4 },
    { size: 'SHS 80x80x4', width: 80, height: 80, wall: 4, outerRadius: 8, innerRadius: 4 },
    { size: 'SHS 80x80x5', width: 80, height: 80, wall: 5, outerRadius: 10, innerRadius: 5 },
    { size: 'SHS 100x100x5', width: 100, height: 100, wall: 5, outerRadius: 10, innerRadius: 5 },
    { size: 'SHS 120x120x6', width: 120, height: 120, wall: 6, outerRadius: 12, innerRadius: 6 },
  ],
});

/** EN 10219-2:2019 Rectangular Hollow Sections (RHS, mm; ro = 2t, ri = t). */
export const EN_RHS_SECTIONS: SectionTable = freezeTable({
  id: 'en-rhs',
  kind: 'rect-tube',
  label: 'EN 10219 Rectangular Hollow Sections (RHS)',
  source: 'EN 10219-2:2019 nominal dimensions (mm)',
  rows: [
    { size: 'RHS 60x40x3', width: 40, height: 60, wall: 3, outerRadius: 6, innerRadius: 3 },
    { size: 'RHS 80x40x3', width: 40, height: 80, wall: 3, outerRadius: 6, innerRadius: 3 },
    { size: 'RHS 80x40x4', width: 40, height: 80, wall: 4, outerRadius: 8, innerRadius: 4 },
    { size: 'RHS 100x50x4', width: 50, height: 100, wall: 4, outerRadius: 8, innerRadius: 4 },
    { size: 'RHS 100x60x4', width: 60, height: 100, wall: 4, outerRadius: 8, innerRadius: 4 },
    { size: 'RHS 120x60x5', width: 60, height: 120, wall: 5, outerRadius: 10, innerRadius: 5 },
    { size: 'RHS 150x100x6', width: 100, height: 150, wall: 6, outerRadius: 12, innerRadius: 6 },
  ],
});

/** EN 10219-2:2019 Circular Hollow Sections (CHS, mm). */
export const EN_CHS_SECTIONS: SectionTable = freezeTable({
  id: 'en-chs',
  kind: 'round-tube',
  label: 'EN 10219 Circular Hollow Sections (CHS)',
  source: 'EN 10219-2:2019 nominal dimensions (mm)',
  rows: [
    { size: 'CHS 33.7x2.6', diameter: 33.7, wall: 2.6 },
    { size: 'CHS 42.4x3.2', diameter: 42.4, wall: 3.2 },
    { size: 'CHS 48.3x3.2', diameter: 48.3, wall: 3.2 },
    { size: 'CHS 60.3x3.6', diameter: 60.3, wall: 3.6 },
    { size: 'CHS 76.1x4.0', diameter: 76.1, wall: 4.0 },
    { size: 'CHS 88.9x4.0', diameter: 88.9, wall: 4.0 },
    { size: 'CHS 114.3x5.0', diameter: 114.3, wall: 5.0 },
  ],
});

// ---------------------------------------------------------------------------
// North American AISC 15th Ed. Wide-Flange (W) & Hollow Structural Sections (HSS)
// ---------------------------------------------------------------------------

/** AISC 15th Ed. Wide-Flange W-Shapes (converted to mm). */
export const AISC_W_SECTIONS: SectionTable = freezeTable({
  id: 'aisc-w',
  kind: 'i-beam',
  label: 'AISC Wide-Flange W-Shapes',
  source: 'AISC Steel Construction Manual 15th Ed. nominal dimensions (mm)',
  rows: [
    { size: 'W4x13', height: 105.7, width: 103.1, web: 7.1, flange: 8.8, rootRadius: 8.9, toeRadius: 0, flangeSlope: 0 },
    { size: 'W6x15', height: 152.1, width: 152.1, web: 5.8, flange: 6.6, rootRadius: 9.7, toeRadius: 0, flangeSlope: 0 },
    { size: 'W8x18', height: 206.8, width: 133.4, web: 5.8, flange: 8.4, rootRadius: 10.2, toeRadius: 0, flangeSlope: 0 },
    { size: 'W8x31', height: 203.2, width: 203.2, web: 7.2, flange: 11.0, rootRadius: 10.2, toeRadius: 0, flangeSlope: 0 },
    { size: 'W10x22', height: 258.3, width: 146.1, web: 6.1, flange: 9.1, rootRadius: 12.7, toeRadius: 0, flangeSlope: 0 },
    { size: 'W10x33', height: 247.1, width: 202.2, web: 7.4, flange: 11.0, rootRadius: 12.7, toeRadius: 0, flangeSlope: 0 },
    { size: 'W12x26', height: 310.4, width: 164.8, web: 5.8, flange: 9.7, rootRadius: 12.7, toeRadius: 0, flangeSlope: 0 },
  ],
});

/** AISC / ASTM A500 Rectangular & Square HSS (converted to mm). */
export const AISC_HSS_RECT_SECTIONS: SectionTable = freezeTable({
  id: 'aisc-hss-rect',
  kind: 'rect-tube',
  label: 'AISC Rectangular & Square HSS',
  source: 'AISC Steel Construction Manual 15th Ed. / ASTM A500 nominal dimensions (mm)',
  rows: [
    { size: 'HSS2x2x1/8', width: 50.8, height: 50.8, wall: 2.95, outerRadius: 5.9, innerRadius: 2.95 },
    { size: 'HSS2x2x3/16', width: 50.8, height: 50.8, wall: 4.42, outerRadius: 8.84, innerRadius: 4.42 },
    { size: 'HSS3x2x3/16', width: 50.8, height: 76.2, wall: 4.42, outerRadius: 8.84, innerRadius: 4.42 },
    { size: 'HSS3x3x3/16', width: 76.2, height: 76.2, wall: 4.42, outerRadius: 8.84, innerRadius: 4.42 },
    { size: 'HSS4x2x1/4', width: 50.8, height: 101.6, wall: 5.92, outerRadius: 11.84, innerRadius: 5.92 },
    { size: 'HSS4x4x1/4', width: 101.6, height: 101.6, wall: 5.92, outerRadius: 11.84, innerRadius: 5.92 },
    { size: 'HSS6x4x1/4', width: 101.6, height: 152.4, wall: 5.92, outerRadius: 11.84, innerRadius: 5.92 },
  ],
});

/** AISC / ASTM A500 Round HSS (converted to mm). */
export const AISC_HSS_ROUND_SECTIONS: SectionTable = freezeTable({
  id: 'aisc-hss-round',
  kind: 'round-tube',
  label: 'AISC Round HSS',
  source: 'AISC Steel Construction Manual 15th Ed. / ASTM A500 nominal dimensions (mm)',
  rows: [
    { size: 'HSS2.375x0.154', diameter: 60.3, wall: 3.63 },
    { size: 'HSS3.500x0.216', diameter: 88.9, wall: 5.11 },
    { size: 'HSS4.500x0.237', diameter: 114.3, wall: 5.59 },
    { size: 'HSS6.625x0.280', diameter: 168.3, wall: 6.60 },
  ],
});

export type StandardSectionCatalogId =
  | 'en-ipe'
  | 'en-hea'
  | 'en-shs'
  | 'en-rhs'
  | 'en-chs'
  | 'aisc-w'
  | 'aisc-hss-rect'
  | 'aisc-hss-round';

/** Frozen map of all standard EN / ISO / AISC structural steel section tables. */
export const STANDARD_SECTION_TABLES: Readonly<Record<StandardSectionCatalogId, SectionTable>> = Object.freeze({
  'en-ipe': EN_IPE_SECTIONS,
  'en-hea': EN_HEA_SECTIONS,
  'en-shs': EN_SHS_SECTIONS,
  'en-rhs': EN_RHS_SECTIONS,
  'en-chs': EN_CHS_SECTIONS,
  'aisc-w': AISC_W_SECTIONS,
  'aisc-hss-rect': AISC_HSS_RECT_SECTIONS,
  'aisc-hss-round': AISC_HSS_ROUND_SECTIONS,
});

const ALL_STANDARD_TABLES: readonly SectionTable[] = Object.freeze(Object.values(STANDARD_SECTION_TABLES));

export interface StandardSectionLookupHit {
  readonly table: SectionTable;
  readonly row: SectionTableRow;
  readonly spec: FrameSectionSpec;
  readonly source: string;
}

/**
 * Looks up a standard EN/ISO or AISC profile by designation (case- and whitespace-insensitive,
 * e.g. `'IPE120'`, `'HEA160'`, `'SHS 50x50x4'`, `'RHS 80x40x4'`, `'CHS 48.3x3.2'`, `'W8x18'`, `'HSS4x2x1/4'`).
 */
export function lookupStandardSection(code: string): StandardSectionLookupHit | null {
  if (typeof code !== 'string') return null;
  const norm = code.trim().replace(/\s+/g, ' ').toUpperCase();
  if (!norm) return null;
  for (const table of ALL_STANDARD_TABLES) {
    for (const row of table.rows) {
      if (row.size.toUpperCase() === norm || row.size.replace(/\s+/g, '').toUpperCase() === norm.replace(/\s+/g, '')) {
        const hit = lookupSection(table, row.size);
        if ('spec' in hit) {
          return {
            table,
            row,
            spec: hit.spec,
            source: hit.source ?? table.source ?? '',
          };
        }
      }
    }
  }
  return null;
}

/** Lists all available standard EN/ISO/AISC profile codes, optionally filtered by catalog ID. */
export function listStandardSectionCodes(catalog?: StandardSectionCatalogId): readonly string[] {
  if (catalog !== undefined) {
    if (typeof catalog !== 'string' || !Object.hasOwn(STANDARD_SECTION_TABLES, catalog)) {
      return [];
    }
    return STANDARD_SECTION_TABLES[catalog].rows.map(r => r.size);
  }
  return ALL_STANDARD_TABLES.flatMap(t => t.rows.map(r => r.size));
}
