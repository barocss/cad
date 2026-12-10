import {
  O2_RANGES,
  glandCheck,
  oringRowProblem,
  type GlandReport,
  type GlandSpec,
  type ORingRow,
} from '@barocss/cad-parts';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';

export type OringGlandKind = 'piston' | 'rod' | 'face';

export interface OringGlandPresetInput {
  readonly kind: OringGlandKind;
  readonly ring: ORingRow;
  readonly grooveDiameterMM: number;
  readonly grooveWidthMM: number;
  readonly sealDiameterMM: number;
  readonly faceDepthMM: number;
}

export interface OringGlandPreset {
  readonly id: string;
  readonly label: string;
  readonly input: OringGlandPresetInput;
}

export const ORING_GLAND_KIND_OPTIONS: readonly {
  readonly value: OringGlandKind;
  readonly label: string;
}[] = [
  { value: 'piston', label: 'Piston Radial Gland (Groove in Shaft)' },
  { value: 'rod', label: 'Rod Radial Gland (Groove in Bore)' },
  { value: 'face', label: 'Static Face Gland (Axial Groove)' },
];

export const ORING_GLAND_PRESETS: readonly OringGlandPreset[] = [
  {
    id: 'as568-214-piston',
    label: 'AS568-214 Piston Seal (Ø32 Bore · 3.53 mm CS)',
    input: {
      kind: 'piston',
      ring: {
        id: 'AS568-214',
        dash: '-214',
        insideDiameter: 24.99,
        crossSection: 3.53,
        source: 'AS568D Standard O-Ring Size Table',
      },
      grooveDiameterMM: 26.2,
      grooveWidthMM: 4.5,
      sealDiameterMM: 32.0,
      faceDepthMM: 2.65,
    },
  },
  {
    id: 'as568-210-rod',
    label: 'AS568-210 Hydraulic Rod Seal (Ø20 Rod · 3.53 mm CS)',
    input: {
      kind: 'rod',
      ring: {
        id: 'AS568-210',
        dash: '-210',
        insideDiameter: 18.64,
        crossSection: 3.53,
        source: 'AS568D Standard O-Ring Size Table',
      },
      grooveDiameterMM: 25.6,
      grooveWidthMM: 4.5,
      sealDiameterMM: 20.0,
      faceDepthMM: 2.65,
    },
  },
  {
    id: 'as568-222-face',
    label: 'AS568-222 Static Face Flange Seal (Ø38 ID · 3.53 mm CS)',
    input: {
      kind: 'face',
      ring: {
        id: 'AS568-222',
        dash: '-222',
        insideDiameter: 37.69,
        crossSection: 3.53,
        source: 'AS568D Standard O-Ring Size Table',
      },
      grooveDiameterMM: 38.5,
      grooveWidthMM: 4.7,
      sealDiameterMM: 44.0,
      faceDepthMM: 2.65,
    },
  },
];

export interface OringGlandEval {
  readonly report: GlandReport;
  readonly passesAllGuidance: boolean;
  readonly crossSectionSvg: string;
}

export function getOringGlandPreset(id: string): OringGlandPreset {
  return ORING_GLAND_PRESETS.find(p => p.id === id) ?? ORING_GLAND_PRESETS[0];
}

export function validateOringPresetRows(): readonly (string | null)[] {
  return ORING_GLAND_PRESETS.map(p => oringRowProblem(p.input.ring));
}

export function buildOringGlandSvg(report: GlandReport): string {
  const w = report.width;
  const h = report.depth;
  const cs = report.stretchedCrossSection;
  const scale = Math.min(130 / Math.max(w, 2), 54 / Math.max(h, cs, 2));
  const gw = w * scale;
  const gh = h * scale;
  const gx = 150 - gw / 2;
  const gy = 84 - gh;

  // Squeezed O-ring ellipse preserving cross-sectional area (pi*r^2 = pi*rx*ry)
  const ry = gh / 2;
  const rx = Math.min(gw * 0.49, (cs * cs * scale * scale) / (4 * Math.max(4, ry)));
  const cx = 150;
  const cy = gy + gh / 2;

  const statusColor = report.warnings.length === 0 ? '#22c55e' : '#f59e0b';

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 106" width="300" height="106">
  <rect x="0" y="0" width="300" height="106" rx="4" fill="#14171c" />
  <text x="12" y="14" fill="#cbd5e1" font-family="ui-monospace, monospace" font-size="8.8">${report.ring} ${report.kind.toUpperCase()} Gland · Sq ${report.squeezeStretchedPercent.toFixed(1)}% · Fill ${report.fillStretchedPercent.toFixed(1)}%</text>
  <rect x="26" y="${(gy - 10).toFixed(1)}" width="248" height="10" fill="#334155" />
  <path d="M26 ${gy.toFixed(1)} H${gx.toFixed(1)} V84 H${(gx + gw).toFixed(1)} V${gy.toFixed(1)} H274 V94 H26 Z" fill="#1e293b" stroke="#64748b" stroke-width="1" />
  <circle cx="${cx.toFixed(1)}" cy="${(84 - (cs * scale) / 2).toFixed(1)}" r="${((cs * scale) / 2).toFixed(1)}" fill="none" stroke="#94a3b8" stroke-dasharray="2,2" stroke-width="0.9" />
  <ellipse cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" rx="${rx.toFixed(1)}" ry="${ry.toFixed(1)}" fill="${statusColor}" fill-opacity="0.35" stroke="${statusColor}" stroke-width="1.5" />
  <text x="12" y="102" fill="#94a3b8" font-family="ui-monospace, monospace" font-size="8">w=${w.toFixed(2)} mm · h=${h.toFixed(2)} mm · CS'=${cs.toFixed(2)} mm</text>
</svg>`;
}

export function evaluateOringGlandPanel(input: OringGlandPresetInput): OringGlandEval {
  const spec: GlandSpec = {
    kind: input.kind,
    ring: input.ring,
    grooveDiameter: input.grooveDiameterMM,
    width: input.grooveWidthMM,
    ...(input.kind === 'face'
      ? { depth: input.faceDepthMM, ranges: O2_RANGES.face }
      : { sealDiameter: input.sealDiameterMM, ranges: O2_RANGES.radial }),
  };
  const report = glandCheck(spec);
  return {
    report,
    passesAllGuidance: report.warnings.length === 0,
    crossSectionSvg: buildOringGlandSvg(report),
  };
}

/**
 * Builds a watertight 2-body 3D StudioDoc:
 * - Body 0: Revolved piston/gland carrier with exact rectangular O-ring groove
 * - Body 1: Revolved torus O-ring seated inside the gland groove
 */
export function buildOringGlandStudioDoc(
  input: OringGlandPresetInput,
  report: GlandReport,
): StudioDoc {
  const rInner = Math.max(3, Number((report.grooveDiameter * 0.28).toFixed(3)));
  const rGroove = Number((report.grooveDiameter / 2).toFixed(3));
  const rOuter = Number((rGroove + Math.max(1.5, report.depth)).toFixed(3));
  const w = report.width;
  const shoulder = Math.max(5, w * 1.4);
  const totalH = Number((2 * shoulder + w).toFixed(3));
  const y0 = Number(shoulder.toFixed(3));
  const y1 = Number((shoulder + w).toFixed(3));

  const housingPoints: [number, number][] = [
    [rInner, 0],
    [rOuter, 0],
    [rOuter, y0],
    [rGroove, y0],
    [rGroove, y1],
    [rOuter, y1],
    [rOuter, totalH],
    [rInner, totalH],
  ];

  // Revolved torus O-ring seated in the groove (20-sided smooth polygon cross-section)
  const rRingMinor = Number((report.stretchedCrossSection / 2).toFixed(3));
  const rRingMajor = Number((rGroove + rRingMinor + 0.05).toFixed(3));
  const yMid = Number(((y0 + y1) / 2).toFixed(3));
  const segs = 20;
  const ringPoints: [number, number][] = [];
  for (let i = 0; i < segs; i++) {
    const a = (2 * Math.PI * i) / segs;
    ringPoints.push([
      Number((rRingMajor + rRingMinor * Math.cos(a)).toFixed(3)),
      Number((yMid + rRingMinor * Math.sin(a)).toFixed(3)),
    ]);
  }

  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'polygon',
    plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    points: housingPoints,
  });
  doc = withNode(doc, {
    kind: 'revolve',
    sketch: 0,
    axis: 'y',
    origin: [0, 0],
    angle: 360,
  });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'polygon',
    plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    points: ringPoints,
  });
  doc = withNode(doc, {
    kind: 'revolve',
    sketch: 2,
    axis: 'y',
    origin: [0, 0],
    angle: 360,
  });

  return {
    ...doc,
    parameters: {
      oringGrooveDiaMM: Number(input.grooveDiameterMM.toFixed(2)),
      oringGrooveWidthMM: Number(report.width.toFixed(2)),
      oringGrooveDepthMM: Number(report.depth.toFixed(2)),
      oringSqueezePct: Number(report.squeezeStretchedPercent.toFixed(1)),
    },
  };
}
