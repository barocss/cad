import {
  buildBellcrank,
  buildClevisFork,
  buildEyeBolt,
} from '@barocss/cad-parts';
import { extractBrepManufacturingProfile } from '@barocss/cad-cae/manufacturing';
import type { Brep } from '@barocss/cad';

export type RiggingPartKind = 'bellcrank' | 'clevis-fork' | 'eye-bolt';

export const RIGGING_PART_OPTIONS: readonly {
  readonly value: RiggingPartKind;
  readonly label: string;
}[] = [
  { value: 'bellcrank', label: '90° Bellcrank Lever' },
  { value: 'clevis-fork', label: 'Pneumatic Clevis Fork' },
  { value: 'eye-bolt', label: 'DIN 580 Lifting Eye-Bolt' },
];

export interface RiggingHardwareInput {
  readonly kind: RiggingPartKind;
  readonly primarySizeMM: number;
  readonly boreDiameterMM: number;
  readonly thicknessOrShankMM: number;
  readonly bellcrankAngleDeg: number;
}

export const RIGGING_HARDWARE_DEFAULTS: RiggingHardwareInput = {
  kind: 'bellcrank',
  primarySizeMM: 56,
  boreDiameterMM: 10,
  thicknessOrShankMM: 10,
  bellcrankAngleDeg: 90,
};

export interface RiggingHardwareSummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly kind: RiggingPartKind;
  readonly volumeCm3: number;
  readonly surfaceAreaCm2: number;
  readonly massSteelG: number;
  readonly faceCount: number;
  readonly bboxLabel: string;
  readonly brep: Brep | null;
  readonly schematicSvg: string;
}

function buildRiggingSvg(
  kind: RiggingPartKind,
  volCm3: number,
  massG: number,
  faces: number,
  bboxLabel: string,
): string {
  const W = 280;
  const H = 120;
  const shape =
    kind === 'bellcrank'
      ? [
          `<path d="M 52 82 L 52 34 L 68 34 L 68 66 L 116 66 L 116 82 Z" fill="#38bdf8" fill-opacity="0.25" stroke="#38bdf8" stroke-width="1.6"/>`,
          `<circle cx="60" cy="74" r="5" fill="#0f172a" stroke="#f59e0b" stroke-width="1.5"/>`,
          `<circle cx="60" cy="42" r="3.5" fill="#0f172a" stroke="#22c55e" stroke-width="1.4"/>`,
          `<circle cx="108" cy="74" r="3.5" fill="#0f172a" stroke="#22c55e" stroke-width="1.4"/>`,
        ].join('')
      : kind === 'clevis-fork'
        ? [
            `<rect x="34" y="54" width="32" height="16" rx="2" fill="#38bdf8" fill-opacity="0.25" stroke="#38bdf8" stroke-width="1.5"/>`,
            `<path d="M 66 42 L 118 42 L 118 52 L 80 52 L 80 72 L 118 72 L 118 82 L 66 82 Z" fill="#38bdf8" fill-opacity="0.25" stroke="#38bdf8" stroke-width="1.5"/>`,
            `<circle cx="104" cy="47" r="3" fill="#0f172a" stroke="#f59e0b" stroke-width="1.4"/>`,
            `<circle cx="104" cy="77" r="3" fill="#0f172a" stroke="#f59e0b" stroke-width="1.4"/>`,
          ].join('')
        : [
            `<circle cx="76" cy="46" r="20" fill="none" stroke="#38bdf8" stroke-width="6"/>`,
            `<rect x="64" y="64" width="24" height="7" rx="1.5" fill="#22c55e" fill-opacity="0.35" stroke="#22c55e" stroke-width="1.2"/>`,
            `<rect x="70" y="71" width="12" height="22" rx="1.5" fill="#38bdf8" fill-opacity="0.28" stroke="#38bdf8" stroke-width="1.3"/>`,
          ].join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#0f172a" rx="6"/>`,
    `<text x="10" y="14" fill="#e2e8f0" font-family="monospace" font-size="8.5" font-weight="700">PARAMETRIC 3D B-REP · ${kind.toUpperCase()}</text>`,
    shape,
    `<text x="140" y="46" fill="#38bdf8" font-family="monospace" font-size="8.5" font-weight="700">Vol ${volCm3.toFixed(1)} cm3</text>`,
    `<text x="140" y="62" fill="#22c55e" font-family="monospace" font-size="8">Steel ${massG.toFixed(0)} g</text>`,
    `<text x="140" y="78" fill="#cbd5e1" font-family="monospace" font-size="7.5">${faces} B-Rep faces</text>`,
    `<text x="140" y="94" fill="#94a3b8" font-family="monospace" font-size="7">${bboxLabel}</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateRiggingHardwarePanel(
  input: RiggingHardwareInput,
): RiggingHardwareSummary {
  const fail = (_code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', message: string): never => {
    throw new Error(message);
  };
  try {
    const size = Math.max(24, Math.min(140, input.primarySizeMM));
    const bore = Math.max(4, Math.min(24, input.boreDiameterMM));
    const thick = Math.max(6, Math.min(30, input.thicknessOrShankMM));
    const angle = Math.max(60, Math.min(180, input.bellcrankAngleDeg));

    let brep: Brep;
    if (input.kind === 'bellcrank') {
      const pivotOd = Math.max(bore + 10, 24);
      const endOd = Math.max(bore + 8, 18);
      brep = buildBellcrank(
        {
          armAngle: angle,
          arm1Length: size,
          arm2Length: Math.max(30, size * 0.85),
          thickness: thick,
          pivotOuterDiameter: pivotOd,
          pivotBoreDiameter: bore,
          endOuterDiameter: endOd,
          endBoreDiameter: Math.max(4, bore - 2),
          hubHeight: 4,
          slotLength: 0,
          slotWidth: 0,
          keywayWidth: 0,
          keywayDepth: 0,
        },
        'studio-bellcrank',
        fail,
      );
    } else if (input.kind === 'clevis-fork') {
      const forkW = Math.max(24, size * 0.52);
      const slotW = Math.max(8, forkW * 0.48);
      brep = buildClevisFork(
        {
          forkLength: Math.max(30, size * 0.7),
          forkWidth: forkW,
          forkHeight: Math.max(20, bore * 2.2),
          slotWidth: slotW,
          slotDepth: Math.max(18, size * 0.45),
          pinBoreDiameter: bore,
          shankDiameter: Math.max(12, thick * 1.6),
          shankLength: Math.max(18, size * 0.4),
          rodBoreDiameter: Math.max(6, bore * 0.8),
          rodBoreDepth: Math.max(12, size * 0.25),
        },
        'studio-clevis-fork',
        fail,
      );
    } else {
      const eyeId = Math.max(20, Math.round(size * 0.5));
      const ringD = Math.max(8, thick);
      brep = buildEyeBolt(
        {
          style: 'bolt',
          eyeInnerDiameter: eyeId,
          ringDiameter: ringD,
          shoulderDiameter: Math.max(ringD * 2.8, eyeId, bore * 2.2),
          shoulderHeight: Math.max(10, ringD * 1.2),
          shankDiameter: Math.max(8, bore),
          shankLength: Math.max(18, Math.round(size * 0.4)),
          boreDiameter: 0,
          boreDepth: 0,
        },
        'studio-eye-bolt',
        fail,
      );
    }

    const prof = extractBrepManufacturingProfile(brep, 0);
    const volumeCm3 = prof.volumeMM3 / 1000;
    const surfaceAreaCm2 = prof.surfaceAreaMM2 / 100;
    const massSteelG = volumeCm3 * 7.85;
    const [bx, by, bz] = prof.boundingBoxMM;
    const bboxLabel = `${bx.toFixed(0)}×${by.toFixed(0)}×${bz.toFixed(0)} mm`;
    const schematicSvg = buildRiggingSvg(
      input.kind,
      volumeCm3,
      massSteelG,
      brep.faces.length,
      bboxLabel,
    );

    return {
      valid: true,
      kind: input.kind,
      volumeCm3,
      surfaceAreaCm2,
      massSteelG,
      faceCount: brep.faces.length,
      bboxLabel,
      brep,
      schematicSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      kind: input.kind,
      volumeCm3: 0,
      surfaceAreaCm2: 0,
      massSteelG: 0,
      faceCount: 0,
      bboxLabel: '—',
      brep: null,
      schematicSvg: '',
    };
  }
}
