import {
  computeDualHandSectionPlane,
  measureXrSpatialDistance,
  xrMetersToCadMM,
  type XrSectionPlane,
  type XrSpatialMeasurement,
} from '@barocss/cad-cae';

export const WEBXR_SCALE_PRESETS: readonly {
  readonly id: 'full-1-1' | 'tabletop-1-5' | 'detail-2-1';
  readonly label: string;
  readonly scaleFactor: number;
}[] = [
  { id: 'full-1-1', label: '1:1 Full Scale', scaleFactor: 1.0 },
  { id: 'tabletop-1-5', label: '1:5 Tabletop Model', scaleFactor: 0.2 },
  { id: 'detail-2-1', label: '2:1 Detail Magnify', scaleFactor: 2.0 },
] as const;

export interface WebXrSpatialInput {
  readonly scalePresetId: (typeof WEBXR_SCALE_PRESETS)[number]['id'];
  readonly leftXM: number;
  readonly leftYM: number;
  readonly rightXM: number;
  readonly rightYM: number;
  readonly heightZM: number;
}

export const WEBXR_SPATIAL_DEFAULTS: Readonly<WebXrSpatialInput> = {
  scalePresetId: 'full-1-1',
  leftXM: -0.22,
  leftYM: 0.05,
  rightXM: 0.26,
  rightYM: 0.14,
  heightZM: 1.15,
};

export interface WebXrSpatialEvaluation {
  readonly valid: boolean;
  readonly error: string | null;
  readonly scaleFactor: number;
  readonly leftMM: readonly [number, number, number];
  readonly rightMM: readonly [number, number, number];
  readonly sectionPlane: XrSectionPlane;
  readonly measurement: XrSpatialMeasurement;
  readonly spatialSvg: string;
}

function renderWebXrSvg(
  leftMM: readonly [number, number, number],
  rightMM: readonly [number, number, number],
  plane: XrSectionPlane,
  meas: XrSpatialMeasurement,
): string {
  const W = 330;
  const H = 148;
  const cx = W * 0.5;
  const cy = 78;

  const maxSpan = Math.max(
    200,
    Math.abs(leftMM[0]),
    Math.abs(rightMM[0]),
    Math.abs(leftMM[1]),
    Math.abs(rightMM[1]),
  );
  const scale = 115 / maxSpan;
  const lx = cx + leftMM[0] * scale;
  const ly = cy - leftMM[1] * scale;
  const rx = cx + rightMM[0] * scale;
  const ry = cy - rightMM[1] * scale;
  const ox = cx + plane.originMM[0] * scale;
  const oy = cy - plane.originMM[1] * scale;
  const nxEnd = ox + plane.normal[0] * 34;
  const nyEnd = oy - plane.normal[1] * 34;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="12" y="15" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">WEBXR DUAL-HAND SECTION &amp; METROLOGY</text>`,
    // Reference grid cross
    `<line x1="14" y1="${cy}" x2="${W - 14}" y2="${cy}" stroke="#1e293b" stroke-width="1"/>`,
    `<line x1="${cx}" y1="24" x2="${cx}" y2="128" stroke="#1e293b" stroke-width="1"/>`,
    // Section bar between L and R hands
    `<line x1="${lx.toFixed(1)}" y1="${ly.toFixed(1)}" x2="${rx.toFixed(1)}" y2="${ry.toFixed(1)}" stroke="#38bdf8" stroke-width="2" stroke-dasharray="4,2"/>`,
    // Section plane normal arrow
    `<line x1="${ox.toFixed(1)}" y1="${oy.toFixed(1)}" x2="${nxEnd.toFixed(1)}" y2="${nyEnd.toFixed(1)}" stroke="#f59e0b" stroke-width="2"/>`,
    `<circle cx="${ox.toFixed(1)}" cy="${oy.toFixed(1)}" r="3" fill="#f59e0b"/>`,
    // Left and right hand pinch markers
    `<circle cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="4.5" fill="#22c55e" stroke="#f8fafc" stroke-width="1"/>`,
    `<text x="${(lx - 6).toFixed(1)}" y="${(ly - 7).toFixed(1)}" text-anchor="end" fill="#4ade80" font-family="monospace" font-size="8">L</text>`,
    `<circle cx="${rx.toFixed(1)}" cy="${ry.toFixed(1)}" r="4.5" fill="#60a5fa" stroke="#f8fafc" stroke-width="1"/>`,
    `<text x="${(rx + 6).toFixed(1)}" y="${(ry - 7).toFixed(1)}" fill="#93c5fd" font-family="monospace" font-size="8">R</text>`,
    `<text x="12" y="${H - 6}" fill="#cbd5e1" font-family="monospace" font-size="8">Span ${meas.distanceMM.toFixed(1)} mm · Normal (${plane.normal[0].toFixed(2)}, ${plane.normal[1].toFixed(2)}, ${plane.normal[2].toFixed(2)})</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateWebXrSpatial(
  input: WebXrSpatialInput,
): WebXrSpatialEvaluation {
  const preset =
    WEBXR_SCALE_PRESETS.find((p) => p.id === input.scalePresetId) ??
    WEBXR_SCALE_PRESETS[0];
  const scaleFactor = preset.scaleFactor;

  const leftPose = {
    positionM: [input.leftXM, input.leftYM, input.heightZM] as [number, number, number],
    forwardDir: [0, 0.707, -0.707] as [number, number, number],
    pinchStrength: 0.95,
  };
  const rightPose = {
    positionM: [input.rightXM, input.rightYM, input.heightZM] as [number, number, number],
    forwardDir: [0, 0.707, -0.707] as [number, number, number],
    pinchStrength: 0.95,
  };

  const leftMM = xrMetersToCadMM(leftPose.positionM, scaleFactor);
  const rightMM = xrMetersToCadMM(rightPose.positionM, scaleFactor);
  const sectionPlane = computeDualHandSectionPlane(
    leftPose,
    rightPose,
    scaleFactor,
  );
  const measurement = measureXrSpatialDistance(
    leftPose,
    rightPose,
    scaleFactor,
  );

  return {
    valid: true,
    error: null,
    scaleFactor,
    leftMM,
    rightMM,
    sectionPlane,
    measurement,
    spatialSvg: renderWebXrSvg(leftMM, rightMM, sectionPlane, measurement),
  };
}
