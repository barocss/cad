import { checkBrep, evaluateCadPart, outputOf } from '@barocss/cad';
import {
  buildSheetBendTree,
  flatPattern,
  mapFlatPointToFolded,
  mapFoldedPointToFlat,
  registerCadSheetOperations,
  type SheetBendTree,
} from '@barocss/cad-sheet';

registerCadSheetOperations();

export type SheetBendPresetId = 'l-bracket-90' | 'heavy-bracket-110' | 'thin-enclosure-flange';

export interface SheetBendPresetSpec {
  readonly id: SheetBendPresetId;
  readonly label: string;
  readonly widthMM: number;
  readonly depthMM: number;
  readonly flangeLenMM: number;
  readonly thicknessMM: number;
  readonly bendRadiusMM: number;
  readonly bendAngleDeg: number;
  readonly kFactor: number;
}

export const SHEET_BEND_TREE_PRESETS: readonly SheetBendPresetSpec[] = [
  {
    id: 'l-bracket-90',
    label: '90° L-Bracket (80×50×2 mm)',
    widthMM: 80,
    depthMM: 50,
    flangeLenMM: 30,
    thicknessMM: 2,
    bendRadiusMM: 2,
    bendAngleDeg: 90,
    kFactor: 0.4,
  },
  {
    id: 'heavy-bracket-110',
    label: '110° Gusset Flange (90×55×3 mm)',
    widthMM: 90,
    depthMM: 55,
    flangeLenMM: 34,
    thicknessMM: 3,
    bendRadiusMM: 3.5,
    bendAngleDeg: 110,
    kFactor: 0.44,
  },
  {
    id: 'thin-enclosure-flange',
    label: '90° Thin Chassis Lip (70×45×1.2 mm)',
    widthMM: 70,
    depthMM: 45,
    flangeLenMM: 22,
    thicknessMM: 1.2,
    bendRadiusMM: 1.5,
    bendAngleDeg: 90,
    kFactor: 0.38,
  },
];

export interface SheetBendTreeInput {
  readonly presetId: SheetBendPresetId;
  readonly kFactor: number;
  readonly probeTarget: 'flange' | 'bend';
  readonly flatCutRadiusMM: number;
}

export const SHEET_BEND_TREE_DEFAULTS: SheetBendTreeInput = {
  presetId: 'l-bracket-90',
  kFactor: 0.4,
  probeTarget: 'bend',
  flatCutRadiusMM: 4.5,
};

export interface SheetBendTreeEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly planeNodeCount: number;
  readonly bendNodeCount: number;
  readonly flatSizeMM: readonly [number, number];
  readonly probe2D: readonly [number, number];
  readonly probe3D: readonly [number, number, number];
  readonly roundTripErrMM: number;
  readonly flatCutValid: boolean;
  readonly refoldedHoleAreaMM2: number;
  readonly diagramSvg: string;
}

function renderBendTreeSvg(
  tree: SheetBendTree,
  probe2D: readonly [number, number],
  cutCenter: readonly [number, number],
  cutRadiusMM: number,
  flatW: number,
  flatH: number,
): string {
  const W = 320;
  const H = 156;
  const scale = Math.min(268 / Math.max(1, flatW), 94 / Math.max(1, flatH));
  const ox = (W - flatW * scale) * 0.5;
  const oy = 25 + (98 - flatH * scale) * 0.5;
  const mx = (x: number) => ox + x * scale;
  const my = (y: number) => oy + (flatH - y) * scale;

  const rects = tree.nodes
    .map((n) => {
      const x0 = mx(n.flatBox.min[0]);
      const x1 = mx(n.flatBox.max[0]);
      const y0 = my(n.flatBox.max[1]);
      const y1 = my(n.flatBox.min[1]);
      const fill =
        n.kind === 'bend'
          ? '#f59e0b'
          : n.depth === 0
            ? '#38bdf8'
            : '#22c55e';
      return `<rect x="${x0.toFixed(1)}" y="${y0.toFixed(1)}" width="${Math.max(2, x1 - x0).toFixed(1)}" height="${Math.max(2, y1 - y0).toFixed(1)}" fill="${fill}" fill-opacity="0.28" stroke="${fill}" stroke-width="1.2"/>`;
    })
    .join('');

  const cutSvg = `<circle cx="${mx(cutCenter[0]).toFixed(1)}" cy="${my(cutCenter[1]).toFixed(1)}" r="${Math.max(2, cutRadiusMM * scale).toFixed(1)}" fill="#0f172a" stroke="#f87171" stroke-width="1.5"/>`;
  const probeSvg = `<circle cx="${mx(probe2D[0]).toFixed(1)}" cy="${my(probe2D[1]).toFixed(1)}" r="3.5" fill="#f8fafc" stroke="#38bdf8" stroke-width="1.5"/>`;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="12" y="16" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">FLAT↔FOLDED BEND TREE · ${flatW.toFixed(1)}×${flatH.toFixed(1)} mm</text>`,
    rects,
    cutSvg,
    probeSvg,
    `<text x="12" y="${H - 7}" fill="#94a3b8" font-family="monospace" font-size="8.5">Blue: Base · Amber: Bend Zone · Green: Flange · Red: Refolded Flat Cut</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateSheetBendTree(
  input: SheetBendTreeInput,
): SheetBendTreeEvalResult {
  const preset =
    SHEET_BEND_TREE_PRESETS.find((p) => p.id === input.presetId) ??
    SHEET_BEND_TREE_PRESETS[0];
  const K = Math.max(0.2, Math.min(0.65, input.kFactor));
  const cutR = Math.max(1.5, Math.min(8, input.flatCutRadiusMM));

  try {
    const baseFeatures = [
      {
        id: 'sk',
        kind: 'sketch' as const,
        profile: 'polygon' as const,
        points: [
          [0, 0] as [number, number],
          [preset.widthMM, 0] as [number, number],
          [preset.widthMM, preset.depthMM] as [number, number],
          [0, preset.depthMM] as [number, number],
        ],
      },
      {
        id: 'base',
        kind: 'sheet-base' as const,
        sketch: 'sk',
        thickness: preset.thicknessMM,
        bendRadius: preset.bendRadiusMM,
        kFactor: K,
      },
      {
        id: 'fl',
        kind: 'sheet-flange' as const,
        target: 'base',
        edge: 'base.side1|base.top',
        length: preset.flangeLenMM,
        angle: preset.bendAngleDeg,
        position: 'bend-outside' as const,
      },
    ];

    const res = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: baseFeatures,
    });
    const out = outputOf(res, 'fl');
    if (!out?.brep || !out.sheet) {
      throw new Error('Could not evaluate folded sheet-metal solid.');
    }

    const tree = buildSheetBendTree(out.brep, out.sheet);
    const planeNodes = tree.nodes.filter((n) => n.kind === 'plane');
    const bendNodes = tree.nodes.filter((n) => n.kind === 'bend');
    const flangeNode =
      planeNodes.find((n) => n.depth > 0) ?? planeNodes[0];
    const bendNode = bendNodes[0] ?? flangeNode;
    const probeNode = input.probeTarget === 'bend' ? bendNode : flangeNode;

    const probe2D: [number, number] = [
      (probeNode.flatBox.min[0] + probeNode.flatBox.max[0]) * 0.5,
      (probeNode.flatBox.min[1] + probeNode.flatBox.max[1]) * 0.5,
    ];
    const loc = mapFlatPointToFolded(tree, probe2D);
    if (!loc) throw new Error('Flat-to-folded mapping returned null.');
    const back2D = mapFoldedPointToFlat(tree, loc.faceName, loc.point3);
    const roundTripErrMM = back2D
      ? Math.hypot(back2D[0] - probe2D[0], back2D[1] - probe2D[1])
      : 999;

    const cutCenter: [number, number] = [
      (flangeNode.flatBox.min[0] + flangeNode.flatBox.max[0]) * 0.5,
      (flangeNode.flatBox.min[1] + flangeNode.flatBox.max[1]) * 0.5,
    ];
    const cutRes = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        ...baseFeatures,
        {
          id: 'fc1',
          kind: 'sheet-flat-cut' as const,
          target: 'fl',
          cut: { kind: 'circle' as const, center: cutCenter, radius: cutR },
        },
      ],
    });
    const cutOut = outputOf(cutRes, 'fc1');
    const flatCutValid = Boolean(cutOut?.brep && checkBrep(cutOut.brep).valid);
    let refoldedHoleAreaMM2 = 0;
    let flatW = preset.widthMM;
    let flatH = preset.depthMM + preset.flangeLenMM;
    if (cutOut?.brep && cutOut.sheet) {
      const fp = flatPattern(cutOut.brep, {
        thickness: preset.thicknessMM,
        kFactor: K,
        fixedFace: cutOut.sheet.fixedFace,
      });
      flatW = fp.box.max[0] - fp.box.min[0];
      flatH = fp.box.max[1] - fp.box.min[1];
      const hole = fp.loops.find((l) => !l.outer);
      if (hole) refoldedHoleAreaMM2 = Math.abs(hole.area);
    }

    const diagramSvg = renderBendTreeSvg(
      tree,
      probe2D,
      cutCenter,
      cutR,
      flatW,
      flatH,
    );

    return {
      valid: true,
      error: null,
      planeNodeCount: planeNodes.length,
      bendNodeCount: bendNodes.length,
      flatSizeMM: [flatW, flatH],
      probe2D,
      probe3D: [loc.point3[0], loc.point3[1], loc.point3[2]],
      roundTripErrMM,
      flatCutValid,
      refoldedHoleAreaMM2,
      diagramSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      planeNodeCount: 0,
      bendNodeCount: 0,
      flatSizeMM: [0, 0],
      probe2D: [0, 0],
      probe3D: [0, 0, 0],
      roundTripErrMM: 0,
      flatCutValid: false,
      refoldedHoleAreaMM2: 0,
      diagramSvg: '',
    };
  }
}
