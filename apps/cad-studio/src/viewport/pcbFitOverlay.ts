import type {
  PcbEnclosureFitReport,
  PcbFitCheckStatus,
  PcbRevisionDiffReport,
  PcbStepBoundsMM,
} from '@barocss/cad-model/assembly';
import type { OverlayDrawing } from './overlayDrawing';

export interface PcbFitOverlayLabel {
  readonly text: string;
  readonly at: readonly [number, number, number];
}

const COLOR_PASS: [number, number, number] = [0.16, 0.84, 0.62];
const COLOR_FAIL: [number, number, number] = [0.95, 0.20, 0.18];
const COLOR_UNTESTED: [number, number, number] = [0.68, 0.72, 0.78];
const COLOR_CONN: [number, number, number] = [0.35, 0.72, 1.0];
const COLOR_NOSE_CLEAR: [number, number, number] = [0.22, 0.78, 0.88];
const COLOR_NOSE_WARN: [number, number, number] = [0.96, 0.62, 0.16];

function statusColor(status: PcbFitCheckStatus): [number, number, number] {
  return status === 'pass' ? COLOR_PASS : status === 'fail' ? COLOR_FAIL : COLOR_UNTESTED;
}

function appendCircleRing(
  out: number[],
  cx: number,
  cy: number,
  z: number,
  radius: number,
  segments = 24,
) {
  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = ((i + 1) / segments) * Math.PI * 2;
    out.push(
      cx + Math.cos(a0) * radius, cy + Math.sin(a0) * radius, z,
      cx + Math.cos(a1) * radius, cy + Math.sin(a1) * radius, z,
    );
  }
}

function appendSegment(out: number[], a: readonly [number, number, number], b: readonly [number, number, number]) {
  out.push(a[0], a[1], a[2], b[0], b[1], b[2]);
}

function appendWireBox(out: number[], b: PcbStepBoundsMM) {
  const [x0, y0, z0] = b.min;
  const [x1, y1, z1] = b.max;
  const corners: [number, number, number][] = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  const edges = [
    [0, 1], [1, 2], [2, 3], [3, 0],
    [4, 5], [5, 6], [6, 7], [7, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];
  for (const [i, j] of edges) appendSegment(out, corners[i], corners[j]);
}

function appendRectOnWall(
  out: number[],
  axis: '+Y' | '-Y' | '+X' | '-X',
  coord: number,
  centerUV: readonly [number, number],
  sizeUV: readonly [number, number],
  cross = false,
) {
  const halfU = sizeUV[0] / 2;
  const halfV = sizeUV[1] / 2;
  const u0 = centerUV[0] - halfU;
  const u1 = centerUV[0] + halfU;
  const v0 = centerUV[1] - halfV;
  const v1 = centerUV[1] + halfV;
  const pt = (u: number, v: number): [number, number, number] =>
    axis === '+Y' || axis === '-Y' ? [u, coord, v] : [coord, u, v];
  const p0 = pt(u0, v0), p1 = pt(u1, v0), p2 = pt(u1, v1), p3 = pt(u0, v1);
  appendSegment(out, p0, p1);
  appendSegment(out, p1, p2);
  appendSegment(out, p2, p3);
  appendSegment(out, p3, p0);
  if (cross) {
    appendSegment(out, p0, p2);
    appendSegment(out, p1, p3);
  }
}

function makeBoxDrawing(
  name: string,
  b: PcbStepBoundsMM,
  color: [number, number, number],
  opacity: number,
): OverlayDrawing {
  const [x0, y0, z0] = b.min;
  const [x1, y1, z1] = b.max;
  const positions = new Float32Array([
    // -Z bottom
    x0, y0, z0, x0, y1, z0, x1, y1, z0, x1, y0, z0,
    // +Z top
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
    // -Y front
    x0, y0, z0, x1, y0, z0, x1, y0, z1, x0, y0, z1,
    // +Y back
    x1, y1, z0, x0, y1, z0, x0, y1, z1, x1, y1, z1,
    // -X left
    x0, y1, z0, x0, y0, z0, x0, y0, z1, x0, y1, z1,
    // +X right
    x1, y0, z0, x1, y1, z0, x1, y1, z1, x1, y0, z1,
  ]);
  const normals = new Float32Array([
    0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1,
    0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
    0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0,
    0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
    -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
    1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0,
  ]);
  const indices = new Uint32Array([
    0, 1, 2, 0, 2, 3,
    4, 5, 6, 4, 6, 7,
    8, 9, 10, 8, 10, 11,
    12, 13, 14, 12, 14, 15,
    16, 17, 18, 16, 18, 19,
    20, 21, 22, 20, 22, 23,
  ]);
  return {
    name,
    positions,
    normals,
    indices,
    topology: 'triangles',
    color,
    opacity,
    lit: true,
    decal: false,
  };
}

const EMPTY_OVERLAY_DRAWINGS: OverlayDrawing[] = [];
const EMPTY_OVERLAY_LABELS: PcbFitOverlayLabel[] = [];

/** Build display-only WebGPU/WebGL2 `OverlayDrawing[]` for Stage 2 PCB-enclosure fit inspection. */
export function buildPcbEnclosureFitOverlayDrawings(report: PcbEnclosureFitReport | null): OverlayDrawing[] {
  if (!report) return EMPTY_OVERLAY_DRAWINGS;
  const out: OverlayDrawing[] = [];
  const standoffZ = report.datumCheck.standoffTopZMM ?? 4.0;
  const boardTopZ = report.datumCheck.boardWorldBoundsMM?.max[2] ?? (standoffZ + 1.6);

  // 1. Mounting holes: datum rings + actual PCB bore rings + misalignment vectors
  const holePassLines: number[] = [];
  const holeFailLines: number[] = [];
  const holeUntestedLines: number[] = [];
  for (const h of report.mountingHoles) {
    const failed = h.status === 'fail' || h.passage.status === 'fail';
    const untested = h.status === 'untested' || h.passage.status === 'untested';
    const target = failed ? holeFailLines : untested ? holeUntestedLines : holePassLines;
    const datumR = h.expectedBoardDiameterMM / 2;
    appendCircleRing(target, h.enclosureDatumCenterMM[0], h.enclosureDatumCenterMM[1], standoffZ + 0.04, datumR);
    if (h.pcbCenterMM && h.pcbDiameterMM) {
      appendCircleRing(target, h.pcbCenterMM[0], h.pcbCenterMM[1], boardTopZ + 0.06, h.pcbDiameterMM / 2);
      if (h.status === 'fail' && (h.centerOffsetMM ?? 0) > 1e-4) {
        appendSegment(
          target,
          [h.enclosureDatumCenterMM[0], h.enclosureDatumCenterMM[1], boardTopZ + 0.08],
          [h.pcbCenterMM[0], h.pcbCenterMM[1], boardTopZ + 0.08],
        );
      }
    }
  }
  if (holePassLines.length) {
    out.push({ name: 'fit:holes:pass', positions: Float32Array.from(holePassLines), topology: 'lines', color: COLOR_PASS, opacity: 0.95, width: 2 });
  }
  if (holeFailLines.length) {
    out.push({ name: 'fit:holes:fail', positions: Float32Array.from(holeFailLines), topology: 'lines', color: COLOR_FAIL, opacity: 1, width: 2.5 });
  }
  if (holeUntestedLines.length) {
    out.push({ name: 'fit:holes:untested', positions: Float32Array.from(holeUntestedLines), topology: 'lines', color: COLOR_UNTESTED, opacity: 0.85, width: 1.5 });
  }

  // 2. Lid clearance stem + overlap volume box
  const lid = report.lidClearance;
  if (lid.tallestWorldBoundsMM && lid.componentTopZMM !== undefined && lid.lidInnerZMM !== undefined) {
    const tb = lid.tallestWorldBoundsMM;
    const cx = (tb.min[0] + tb.max[0]) / 2;
    const cy = (tb.min[1] + tb.max[1]) / 2;
    const stem: number[] = [];
    appendSegment(stem, [cx, cy, lid.componentTopZMM], [cx, cy, lid.lidInnerZMM]);
    appendSegment(stem, [cx - 1.5, cy, lid.componentTopZMM], [cx + 1.5, cy, lid.componentTopZMM]);
    appendSegment(stem, [cx - 1.5, cy, lid.lidInnerZMM], [cx + 1.5, cy, lid.lidInnerZMM]);
    out.push({
      name: 'fit:lid:stem',
      positions: Float32Array.from(stem),
      topology: 'lines',
      color: statusColor(lid.status),
      opacity: 1,
      width: 2.5,
    });
    if (lid.status === 'fail' && (lid.overlapVolumeMM3 ?? 0) > 1e-6) {
      const zLo = Math.min(lid.lidInnerZMM, lid.componentTopZMM);
      const zHi = Math.max(lid.lidInnerZMM, lid.componentTopZMM);
      const overlapBounds: PcbStepBoundsMM = { min: [tb.min[0], tb.min[1], zLo], max: [tb.max[0], tb.max[1], zHi] };
      out.push(makeBoxDrawing('fit:lid:overlap:mesh', overlapBounds, COLOR_FAIL, 0.45));
      const wire: number[] = [];
      appendWireBox(wire, overlapBounds);
      out.push({ name: 'fit:lid:overlap:wire', positions: Float32Array.from(wire), topology: 'lines', color: COLOR_FAIL, opacity: 1, width: 2 });
    }
  }

  // 3. Connector ports, panel opening cutouts, and synthetic cable plug envelope
  for (const port of report.connectorPorts) {
    const connLines: number[] = [];
    if (port.connectorCenterUVMM && port.connectorFrontSizeUVMM && port.connectorFrontCoordMM !== undefined) {
      appendRectOnWall(connLines, port.insertionAxis, port.connectorFrontCoordMM, port.connectorCenterUVMM, port.connectorFrontSizeUVMM);
      out.push({ name: `fit:port:${port.id}:conn`, positions: Float32Array.from(connLines), topology: 'lines', color: COLOR_CONN, opacity: 0.95, width: 2 });
    }
    const openLines: number[] = [];
    const openCenter = port.actualOpeningCenterUVMM ?? port.expectedOpeningCenterUVMM;
    const openSize = port.actualOpeningSizeUVMM ?? port.expectedOpeningSizeUVMM;
    appendRectOnWall(openLines, port.insertionAxis, port.wallSpanMM[0], openCenter, openSize, port.occluded);
    appendRectOnWall(openLines, port.insertionAxis, port.wallSpanMM[1], openCenter, openSize, false);
    out.push({
      name: `fit:port:${port.id}:opening`,
      positions: Float32Array.from(openLines),
      topology: 'lines',
      color: statusColor(port.status),
      opacity: 1,
      width: 2.5,
    });

    const plug = port.cablePlug;
    if (plug.evaluated && plug.noseBoundsMM && plug.shoulderBoundsMM) {
      const noseWire: number[] = [];
      appendWireBox(noseWire, plug.noseBoundsMM);
      const noseColor = (plug.noseOverlapVolumeMM3 ?? 0) > 1e-6 ? COLOR_FAIL : COLOR_NOSE_CLEAR;
      out.push(makeBoxDrawing(`fit:plug:${port.id}:nose:mesh`, plug.noseBoundsMM, noseColor, 0.28));
      out.push({ name: `fit:plug:${port.id}:nose:wire`, positions: Float32Array.from(noseWire), topology: 'lines', color: noseColor, opacity: 0.95, width: 1.5 });

      const shoulderWire: number[] = [];
      appendWireBox(shoulderWire, plug.shoulderBoundsMM);
      const shoulderColor = plug.status === 'fail' ? COLOR_FAIL : plug.status === 'pass' ? COLOR_PASS : COLOR_NOSE_WARN;
      out.push(makeBoxDrawing(`fit:plug:${port.id}:shoulder:mesh`, plug.shoulderBoundsMM, shoulderColor, plug.status === 'fail' ? 0.36 : 0.22));
      out.push({ name: `fit:plug:${port.id}:shoulder:wire`, positions: Float32Array.from(shoulderWire), topology: 'lines', color: shoulderColor, opacity: 1, width: 2 });

      if (plug.overlapBoundsMM) {
        const clashWire: number[] = [];
        appendWireBox(clashWire, plug.overlapBoundsMM);
        out.push(makeBoxDrawing(`fit:plug:${port.id}:overlap:mesh`, plug.overlapBoundsMM, COLOR_FAIL, 0.65));
        out.push({ name: `fit:plug:${port.id}:overlap:wire`, positions: Float32Array.from(clashWire), topology: 'lines', color: COLOR_FAIL, opacity: 1, width: 2.5 });
      }
    }
  }

  return out;
}

/** Build concise 3D overlay labels for Stage 2 PCB-enclosure fit inspection. */
export function buildPcbEnclosureFitOverlayLabels(report: PcbEnclosureFitReport | null): PcbFitOverlayLabel[] {
  if (!report) return EMPTY_OVERLAY_LABELS;
  const labels: PcbFitOverlayLabel[] = [];
  const boardTopZ = report.datumCheck.boardWorldBoundsMM?.max[2] ?? ((report.datumCheck.standoffTopZMM ?? 4.0) + 1.6);

  for (const h of report.mountingHoles) {
    if (h.status !== 'fail' && h.passage.status !== 'fail') continue;
    const at = h.pcbCenterMM ?? h.enclosureDatumCenterMM;
    labels.push({
      text: h.passage.status === 'fail' && h.status !== 'fail'
        ? `${h.id} passage blocked`
        : h.centerOffsetMM !== undefined ? `${h.id} Δ${h.centerOffsetMM.toFixed(2)} mm` : `${h.id} FAIL`,
      at: [at[0], at[1], boardTopZ + 0.8],
    });
  }

  const lid = report.lidClearance;
  if (lid.tallestWorldBoundsMM && lid.componentTopZMM !== undefined && lid.lidInnerZMM !== undefined) {
    const tb = lid.tallestWorldBoundsMM;
    const cx = (tb.min[0] + tb.max[0]) / 2;
    const cy = (tb.min[1] + tb.max[1]) / 2;
    const cz = (lid.componentTopZMM + lid.lidInnerZMM) / 2;
    const text = lid.clearanceMM !== undefined
      ? `Lid ${lid.clearanceMM >= 0 ? '+' : ''}${lid.clearanceMM.toFixed(2)} mm${(lid.overlapVolumeMM3 ?? 0) > 1e-6 ? ` (${lid.overlapVolumeMM3!.toFixed(1)} mm³)` : ''}`
      : 'Lid UNTESTED';
    labels.push({ text, at: [cx, cy, cz] });
  }

  for (const port of report.connectorPorts) {
    const uv = port.actualOpeningCenterUVMM ?? port.connectorCenterUVMM ?? port.expectedOpeningCenterUVMM;
    const wOuter = port.wallSpanMM[0];
    const at: [number, number, number] = port.insertionAxis === '+Y' || port.insertionAxis === '-Y'
      ? [uv[0], wOuter - (port.insertionAxis === '+Y' ? 1.5 : -1.5), uv[1] + 5]
      : [wOuter - (port.insertionAxis === '+X' ? 1.5 : -1.5), uv[0], uv[1] + 5];
    if (port.occluded) {
      labels.push({ text: `${port.connectorRefdes} OCCLUDED`, at });
    } else if (port.cablePlug.evaluated && port.cablePlug.axialShoulderClearanceMM !== undefined) {
      const cl = port.cablePlug.axialShoulderClearanceMM;
      const text = port.cablePlug.status === 'fail'
        ? `Plug ${cl.toFixed(2)} mm BLOCKED (${(port.cablePlug.shoulderOverlapVolumeMM3 ?? 0).toFixed(1)} mm³)`
        : `Plug +${cl.toFixed(2)} mm CLEAR`;
      labels.push({ text, at });
    } else {
      labels.push({ text: `${port.connectorRefdes} · Plug UNTESTED`, at });
    }
  }

  return labels;
}

const COLOR_REV_PREV: [number, number, number] = [0.68, 0.72, 0.78];
const COLOR_REV_HOLE_MOVE: [number, number, number] = [0.96, 0.62, 0.16];
const COLOR_REV_HEIGHT: [number, number, number] = [0.95, 0.32, 0.85];

function boundsCenter3(b: PcbStepBoundsMM): [number, number, number] {
  return [
    (b.min[0] + b.max[0]) / 2,
    (b.min[1] + b.max[1]) / 2,
    (b.min[2] + b.max[2]) / 2,
  ];
}

function resolveDiffBoardTopWorldZ(diff: PcbRevisionDiffReport): number {
  const localTopZ = diff.board?.revBBoundsMM?.max[2] ?? diff.board?.revABoundsMM?.max[2] ?? 1.6;
  const baseZ = diff.targetInstancePlacement?.position[2] ?? 0;
  return baseZ + localTopZ;
}

/**
 * Build 3D diff preview overlay primitives for a non-blocked Stage 3 revision comparison
 * (moved holes, moved connectors, and changed component heights in world space).
 */
export function buildPcbRevisionDiffOverlayDrawings(diff: PcbRevisionDiffReport | null): OverlayDrawing[] {
  if (!diff || diff.blocked) return EMPTY_OVERLAY_DRAWINGS;
  const out: OverlayDrawing[] = [];
  const topZ = resolveDiffBoardTopWorldZ(diff);

  for (const h of diff.holes) {
    if (h.kind === 'unchanged') continue;
    const radA = Math.max(0.4, (h.revADiameterMM ?? h.revBDiameterMM ?? 3.2) / 2);
    const radB = Math.max(0.4, (h.revBDiameterMM ?? h.revADiameterMM ?? 3.2) / 2);
    if (h.revAWorldCenterMM) {
      const prevLines: number[] = [];
      appendCircleRing(prevLines, h.revAWorldCenterMM[0], h.revAWorldCenterMM[1], topZ + 0.12, radA);
      out.push({
        name: `revdiff:hole:${h.id}:prev`,
        positions: Float32Array.from(prevLines),
        topology: 'lines',
        color: COLOR_REV_PREV,
        opacity: 0.75,
        width: 1.5,
      });
    }
    if (h.revBWorldCenterMM) {
      const nextLines: number[] = [];
      appendCircleRing(nextLines, h.revBWorldCenterMM[0], h.revBWorldCenterMM[1], topZ + 0.16, radB);
      if (h.revAWorldCenterMM) {
        appendSegment(
          nextLines,
          [h.revAWorldCenterMM[0], h.revAWorldCenterMM[1], topZ + 0.16],
          [h.revBWorldCenterMM[0], h.revBWorldCenterMM[1], topZ + 0.16],
        );
      }
      out.push({
        name: `revdiff:hole:${h.id}:next`,
        positions: Float32Array.from(nextLines),
        topology: 'lines',
        color: COLOR_REV_HOLE_MOVE,
        opacity: 1,
        width: 2.5,
      });
    }
  }

  for (const c of diff.components) {
    if (c.kind === 'unchanged') continue;
    const accent = c.isConnector
      ? COLOR_CONN
      : c.kind === 'height_changed' || c.kind === 'moved_and_height_changed'
        ? COLOR_REV_HEIGHT
        : COLOR_REV_HOLE_MOVE;

    if (c.revAWorldBoundsMM) {
      const prevWire: number[] = [];
      appendWireBox(prevWire, c.revAWorldBoundsMM);
      out.push({
        name: `revdiff:comp:${c.refdes}:prev`,
        positions: Float32Array.from(prevWire),
        topology: 'lines',
        color: COLOR_REV_PREV,
        opacity: 0.75,
        width: 1.5,
      });
    }
    if (c.revBWorldBoundsMM) {
      const nextWire: number[] = [];
      appendWireBox(nextWire, c.revBWorldBoundsMM);
      if (c.revAWorldBoundsMM) {
        appendSegment(nextWire, boundsCenter3(c.revAWorldBoundsMM), boundsCenter3(c.revBWorldBoundsMM));
      }
      out.push(makeBoxDrawing(`revdiff:comp:${c.refdes}:mesh`, c.revBWorldBoundsMM, accent, 0.28));
      out.push({
        name: `revdiff:comp:${c.refdes}:next`,
        positions: Float32Array.from(nextWire),
        topology: 'lines',
        color: accent,
        opacity: 1,
        width: 2.2,
      });
    }
  }

  return out;
}

/** Build concise 3D diff labels for moved holes, moved connectors, and changed component heights. */
export function buildPcbRevisionDiffOverlayLabels(diff: PcbRevisionDiffReport | null): PcbFitOverlayLabel[] {
  if (!diff || diff.blocked) return EMPTY_OVERLAY_LABELS;
  const labels: PcbFitOverlayLabel[] = [];
  const topZ = resolveDiffBoardTopWorldZ(diff);

  for (const h of diff.holes) {
    if (h.kind === 'unchanged') continue;
    const at = h.revBWorldCenterMM ?? h.revAWorldCenterMM;
    if (!at) continue;
    const delta = h.offsetMM !== undefined ? `Δ${h.offsetMM.toFixed(2)} mm` : h.kind;
    labels.push({
      text: `${h.id} ${delta}`,
      at: [at[0], at[1], topZ + 1.0],
    });
  }

  for (const c of diff.components) {
    if (c.kind === 'unchanged') continue;
    const b = c.revBWorldBoundsMM ?? c.revAWorldBoundsMM;
    if (!b) continue;
    const center = boundsCenter3(b);
    const parts: string[] = [c.refdes];
    if (c.kind === 'moved' || c.kind === 'moved_and_height_changed') {
      parts.push(`Δ${(c.moveDistanceMM ?? 0).toFixed(2)} mm`);
    }
    if (c.kind === 'height_changed' || c.kind === 'moved_and_height_changed') {
      const hd = c.heightDeltaMM ?? 0;
      parts.push(`Z ${hd >= 0 ? '+' : ''}${hd.toFixed(2)} mm`);
    }
    labels.push({
      text: parts.join(' '),
      at: [center[0], center[1], b.max[2] + 1.0],
    });
  }

  return labels;
}
