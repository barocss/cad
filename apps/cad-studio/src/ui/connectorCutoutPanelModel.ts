import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  connectorRowProblem,
  connectorSectionArea,
  type ConnectorRow,
} from '@barocss/cad-parts/hardware';

export type ConnectorPresetId = 'usb-c-stadium' | 'rj45-rect' | 'm12-round';

export interface ConnectorCutoutInput {
  readonly presetId: ConnectorPresetId;
  readonly panelWidthMM: number;
  readonly panelHeightMM: number;
  readonly panelThickMM: number;
  readonly openingWidthMM: number;
  readonly openingHeightMM: number;
  readonly openingDepthMM: number;
  readonly clearancePerSideMM: number;
  readonly plugProtrusionMM: number;
  readonly keepOutMarginMM: number;
  readonly keepOutDepthMM: number;
  readonly rotationDeg: number;
}

export interface ConnectorPreset {
  readonly id: ConnectorPresetId;
  readonly label: string;
  readonly shape: 'stadium' | 'rect' | 'round';
  readonly cornerRadiusMM?: number;
  readonly summary: string;
  readonly input: ConnectorCutoutInput;
}

export interface ConnectorCutoutEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly shape: 'stadium' | 'rect' | 'round';
  readonly openingAreaMM2: number;
  readonly plugAreaMM2: number;
  readonly keepOutWidthMM: number;
  readonly keepOutHeightMM: number;
  readonly keepOutDepthMM: number;
  readonly row: ConnectorRow | null;
}

export interface ConnectorCutoutBuildResult {
  readonly doc: StudioDoc;
  readonly bodyCount: number;
  readonly panelVolumeMM3: number;
  readonly plugVolumeMM3: number;
  readonly totalFaces: number;
}

export const CONNECTOR_PRESETS: readonly ConnectorPreset[] = [
  {
    id: 'usb-c-stadium',
    label: 'USB-C Receptacle (Stadium 8.34×2.56 mm)',
    shape: 'stadium',
    summary: 'Stadium I/O panel cutout + seated mating USB-C plug envelope & keep-out zone',
    input: {
      presetId: 'usb-c-stadium',
      panelWidthMM: 40,
      panelHeightMM: 22,
      panelThickMM: 10,
      openingWidthMM: 8.34,
      openingHeightMM: 2.56,
      openingDepthMM: 6.2,
      clearancePerSideMM: 0.08,
      plugProtrusionMM: 4.0,
      keepOutMarginMM: 1.5,
      keepOutDepthMM: 15,
      rotationDeg: 0,
    },
  },
  {
    id: 'rj45-rect',
    label: 'RJ45 Ethernet Jack (Rect 16.0×13.5 mm)',
    shape: 'rect',
    cornerRadiusMM: 0.8,
    summary: 'Rounded rectangular Ethernet panel opening + seated RJ45 plug housing',
    input: {
      presetId: 'rj45-rect',
      panelWidthMM: 48,
      panelHeightMM: 34,
      panelThickMM: 12,
      openingWidthMM: 16.0,
      openingHeightMM: 13.5,
      openingDepthMM: 8.0,
      clearancePerSideMM: 0.2,
      plugProtrusionMM: 6.0,
      keepOutMarginMM: 2.0,
      keepOutDepthMM: 22,
      rotationDeg: 0,
    },
  },
  {
    id: 'm12-round',
    label: 'M12 Circular Bulkhead (Round Ø12.2 mm)',
    shape: 'round',
    summary: 'Circular industrial sensor bulkhead cutout + seated M12 plug body',
    input: {
      presetId: 'm12-round',
      panelWidthMM: 40,
      panelHeightMM: 32,
      panelThickMM: 10,
      openingWidthMM: 12.2,
      openingHeightMM: 12.2,
      openingDepthMM: 6.5,
      clearancePerSideMM: 0.15,
      plugProtrusionMM: 5.5,
      keepOutMarginMM: 2.5,
      keepOutDepthMM: 20,
      rotationDeg: 0,
    },
  },
];

const XY_ORIGIN: readonly [number, number, number] = [0, 0, 0];
const Z_NORMAL: readonly [number, number, number] = [0, 0, 1];
const X_AXIS: readonly [number, number, number] = [1, 0, 0];

export function getConnectorPreset(id: ConnectorPresetId): ConnectorPreset {
  return CONNECTOR_PRESETS.find((p) => p.id === id) ?? CONNECTOR_PRESETS[0];
}

function buildConnectorRow(input: ConnectorCutoutInput): ConnectorRow {
  const preset = getConnectorPreset(input.presetId);
  const shape = preset.shape;
  const opW = Math.max(2, input.openingWidthMM);
  const opH = shape === 'round' ? opW : Math.max(1.5, shape === 'stadium' ? Math.min(opW, input.openingHeightMM) : input.openingHeightMM);
  const opD = Math.max(1, Math.min(input.panelThickMM - 0.8, input.openingDepthMM));
  const gap = Math.max(0.02, Math.min(opH * 0.25, input.clearancePerSideMM));
  const bodyW = +(opW - 2 * gap).toFixed(4);
  const bodyH = shape === 'round' ? bodyW : +(opH - 2 * gap).toFixed(4);
  const bodyLen = +(opD + Math.max(0.5, input.plugProtrusionMM)).toFixed(4);
  const cornerR =
    shape === 'rect' && preset.cornerRadiusMM !== undefined
      ? Math.min(preset.cornerRadiusMM, Math.min(bodyW, bodyH) * 0.35)
      : undefined;

  return {
    id: preset.id,
    name: preset.label,
    opening: {
      shape,
      width: opW,
      height: opH,
      ...(cornerR !== undefined ? { cornerRadius: cornerR } : {}),
      depth: opD,
    },
    body: {
      shape,
      width: bodyW,
      height: bodyH,
      ...(cornerR !== undefined ? { cornerRadius: Math.max(0, +(cornerR - gap * 0.5).toFixed(4)) } : {}),
      length: bodyLen,
    },
    keepOut: {
      margin: Math.max(0.2, input.keepOutMarginMM),
      depth: Math.max(2, input.keepOutDepthMM),
    },
    estimate: true,
  };
}

export function evaluateConnectorCutoutPanel(
  input: ConnectorCutoutInput,
): ConnectorCutoutEvalResult {
  const preset = getConnectorPreset(input.presetId);
  const row = buildConnectorRow(input);
  const problem = connectorRowProblem(row);
  if (problem) {
    return {
      valid: false,
      error: problem,
      shape: preset.shape,
      openingAreaMM2: 0,
      plugAreaMM2: 0,
      keepOutWidthMM: 0,
      keepOutHeightMM: 0,
      keepOutDepthMM: 0,
      row: null,
    };
  }
  if (
    row.opening.width >= input.panelWidthMM - 4 ||
    row.opening.height >= input.panelHeightMM - 4
  ) {
    return {
      valid: false,
      error: 'Opening exceeds panel face clearance (need at least 2 mm edge margin per side).',
      shape: preset.shape,
      openingAreaMM2: 0,
      plugAreaMM2: 0,
      keepOutWidthMM: 0,
      keepOutHeightMM: 0,
      keepOutDepthMM: 0,
      row: null,
    };
  }

  const openingAreaMM2 = connectorSectionArea(row.opening);
  const plugAreaMM2 = row.body ? connectorSectionArea(row.body) : 0;
  const m = row.keepOut?.margin ?? 0;

  return {
    valid: true,
    error: null,
    shape: preset.shape,
    openingAreaMM2,
    plugAreaMM2,
    keepOutWidthMM: (row.body?.width ?? row.opening.width) + 2 * m,
    keepOutHeightMM: (row.body?.height ?? row.opening.height) + 2 * m,
    keepOutDepthMM: row.keepOut?.depth ?? 0,
    row,
  };
}

export function buildConnectorCutoutStudioDoc(
  input: ConnectorCutoutInput,
): ConnectorCutoutBuildResult {
  const evalRes = evaluateConnectorCutoutPanel(input);
  if (!evalRes.valid || !evalRes.row) {
    throw new Error(evalRes.error || 'Invalid connector opening specification.');
  }

  let doc: StudioDoc = {
    ...emptyDoc(),
    connectors: { version: 1, rows: [evalRes.row] },
  };
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    plane: {
      origin: [...XY_ORIGIN],
      normal: [...Z_NORMAL],
      xAxis: [...X_AXIS],
    },
    min: [0, 0],
    max: [input.panelWidthMM, input.panelHeightMM],
  });
  doc = withNode(doc, {
    kind: 'extrude',
    sketch: 0,
    height: input.panelThickMM,
  });
  doc = withNode(doc, {
    kind: 'connector-opening',
    parent: { node: 1, side: 'solid' },
    face: 'n1.top',
    row: evalRes.row.id,
    center: [input.panelWidthMM / 2, input.panelHeightMM / 2, input.panelThickMM],
    ...(input.rotationDeg !== 0 ? { rotation: input.rotationDeg } : {}),
  });
  doc = withNode(doc, {
    kind: 'connector-body',
    opening: 2,
  });

  const ev = evaluateDoc(doc, 2, 4, false);
  if (!ev.ok) {
    throw new Error(ev.error.detail || 'Connector opening/body evaluation refused.');
  }
  const panelBody = ev.bodies.find((b) => b.ref && doc.nodes[b.ref.node]?.kind === 'connector-opening');
  const plugBody = ev.bodies.find((b) => b.ref && doc.nodes[b.ref.node]?.kind === 'connector-body');
  const totalFaces = ev.bodies.reduce((s, b) => s + b.mesh.faces.length, 0);

  return {
    doc,
    bodyCount: ev.bodies.length,
    panelVolumeMM3: panelBody?.volume ?? 0,
    plugVolumeMM3: plugBody?.volume ?? 0,
    totalFaces,
  };
}
