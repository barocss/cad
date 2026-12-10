import {
  buildFrameCornerBracket,
  frameSection,
  lookupSection,
  loopArea,
  loopPerimeter,
  type FrameCornerBracketGussetStyle,
  type SectionTable,
} from '@barocss/cad-frames';
import { extractBrepManufacturingProfile } from '@barocss/cad-cae/manufacturing';
import type { Brep } from '@barocss/cad';

export const STRUCTURAL_SECTION_CATALOG: SectionTable = {
  id: 'studio-frame-catalog',
  kind: 'rect-tube',
  label: 'ISO / AISC Structural Tube Catalog',
  source: 'EN 10219 / ASTM A500 Standard Hollow Sections',
  rows: [
    { size: 'HSS 40x40x3', width: 40, height: 40, wall: 3.0, outerRadius: 6 },
    { size: 'HSS 60x40x4', width: 60, height: 40, wall: 4.0, outerRadius: 8 },
    { size: 'HSS 80x40x4', width: 80, height: 40, wall: 4.0, outerRadius: 8 },
    { size: 'HSS 100x50x5', width: 100, height: 50, wall: 5.0, outerRadius: 10 },
  ],
};

export const CATALOG_SIZE_OPTIONS: readonly string[] =
  STRUCTURAL_SECTION_CATALOG.rows.map((r) => r.size);

export const BRACKET_GUSSET_OPTIONS: readonly {
  readonly value: FrameCornerBracketGussetStyle;
  readonly label: string;
}[] = [
  { value: 'twin-side', label: 'Twin-Side Gussets' },
  { value: 'center', label: 'Center Rib Gusset' },
  { value: 'none', label: 'Plain L-Bracket' },
];

export interface FrameCatalogBracketInput {
  readonly sectionSize: string;
  readonly gussetStyle: FrameCornerBracketGussetStyle;
  readonly legLengthMM: number;
  readonly wallThicknessMM: number;
  readonly boltDiameterMM: number;
}

export const FRAME_CATALOG_BRACKET_DEFAULTS: FrameCatalogBracketInput = {
  sectionSize: CATALOG_SIZE_OPTIONS[1],
  gussetStyle: 'twin-side',
  legLengthMM: 64,
  wallThicknessMM: 6,
  boltDiameterMM: 8,
};

export interface FrameCatalogBracketSummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly sectionSize: string;
  readonly widthMM: number;
  readonly heightMM: number;
  readonly wallMM: number;
  readonly sectionAreaMM2: number;
  readonly outerPerimeterMM: number;
  readonly unitMassKgPerM: number;
  readonly bracketVolumeCm3: number;
  readonly bracketFaceCount: number;
  readonly bracketBrep: Brep | null;
  readonly schematicSvg: string;
}

function buildSectionBracketSvg(
  size: string,
  w: number,
  h: number,
  t: number,
  gussetStyle: FrameCornerBracketGussetStyle,
  areaMM2: number,
  volCm3: number,
): string {
  const W = 280;
  const H = 122;
  const maxDim = Math.max(w, h, 20);
  const s = 54 / maxDim;
  const rw = w * s;
  const rh = h * s;
  const rt = Math.max(2.5, t * s);
  const bx = 56 - rw * 0.5;
  const by = 66 - rh * 0.5;

  const gussetPath =
    gussetStyle === 'none'
      ? ''
      : `<polygon points="178,78 178,42 214,78" fill="${gussetStyle === 'twin-side' ? '#38bdf8' : '#22c55e'}" fill-opacity="0.35" stroke="${gussetStyle === 'twin-side' ? '#38bdf8' : '#22c55e'}" stroke-width="1.4"/>`;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#0f172a" rx="6"/>`,
    `<text x="10" y="14" fill="#e2e8f0" font-family="monospace" font-size="8.5" font-weight="700">${size} · CORNER BRACKET</text>`,
    // Left: hollow section profile
    `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${rw.toFixed(1)}" height="${rh.toFixed(1)}" rx="3" fill="#38bdf8" fill-opacity="0.28" stroke="#38bdf8" stroke-width="1.6"/>`,
    `<rect x="${(bx + rt).toFixed(1)}" y="${(by + rt).toFixed(1)}" width="${Math.max(4, rw - 2 * rt).toFixed(1)}" height="${Math.max(4, rh - 2 * rt).toFixed(1)}" rx="1.5" fill="#0f172a" stroke="#64748b" stroke-width="1"/>`,
    // Right: L-bracket elevation
    `<path d="M 168 32 L 178 32 L 178 78 L 228 78 L 228 88 L 168 88 Z" fill="#1e293b" stroke="#94a3b8" stroke-width="1.5"/>`,
    gussetPath,
    `<text x="10" y="108" fill="#cbd5e1" font-family="monospace" font-size="7.5">A ${areaMM2.toFixed(0)} mm2 · Brkt ${volCm3.toFixed(1)} cm3 (${gussetStyle})</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateFrameCatalogBracket(
  input: FrameCatalogBracketInput,
): FrameCatalogBracketSummary {
  try {
    const found = lookupSection(STRUCTURAL_SECTION_CATALOG, input.sectionSize);
    if ('miss' in found) {
      throw new Error(found.miss);
    }
    const spec = found.spec;
    if (spec.kind !== 'rect-tube') {
      throw new Error('Expected rect-tube section specification.');
    }
    const widthMM = spec.width;
    const heightMM = spec.height;
    const wallMM = spec.wall;

    const sec = frameSection(spec);
    const outerA = Math.abs(loopArea(sec.outer));
    const holeA = sec.holes.reduce((sum, loop) => sum + Math.abs(loopArea(loop)), 0);
    const sectionAreaMM2 = Math.max(1, outerA - holeA);
    const outerPerimeterMM = loopPerimeter(sec.outer);
    const unitMassKgPerM = (sectionAreaMM2 * 1e-6) * 7850;

    const leg = Math.max(36, Math.min(160, input.legLengthMM));
    const wallT = Math.max(3, Math.min(16, input.wallThicknessMM));
    const boltD = Math.max(4, Math.min(16, input.boltDiameterMM));

    const brep = buildFrameCornerBracket(
      {
        gussetStyle: input.gussetStyle,
        legLength: leg,
        legHeight: leg,
        width: Math.max(30, Math.min(100, heightMM)),
        wallThickness: wallT,
        gussetThickness: Math.max(3, wallT - 1),
        boltDiameter: boltD,
        slotLength: 0,
        holesPerLeg: 2,
      },
      'studio-frame-bracket',
      (_code, message) => {
        throw new Error(message);
      },
    );

    const props = extractBrepManufacturingProfile(brep, 0);
    const bracketVolumeCm3 = props.volumeMM3 / 1000;
    const bracketFaceCount = brep.faces.length;

    const schematicSvg = buildSectionBracketSvg(
      input.sectionSize,
      widthMM,
      heightMM,
      wallMM,
      input.gussetStyle,
      sectionAreaMM2,
      bracketVolumeCm3,
    );

    return {
      valid: true,
      sectionSize: input.sectionSize,
      widthMM,
      heightMM,
      wallMM,
      sectionAreaMM2,
      outerPerimeterMM,
      unitMassKgPerM,
      bracketVolumeCm3,
      bracketFaceCount,
      bracketBrep: brep,
      schematicSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      sectionSize: input.sectionSize,
      widthMM: 0,
      heightMM: 0,
      wallMM: 0,
      sectionAreaMM2: 0,
      outerPerimeterMM: 0,
      unitMassKgPerM: 0,
      bracketVolumeCm3: 0,
      bracketFaceCount: 0,
      bracketBrep: null,
      schematicSvg: '',
    };
  }
}
