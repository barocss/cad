import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  encodeKicadPcbGlb,
  importKicadPcb,
  type KicadPcbImportResult,
} from '@barocss/cad-interop/kicad-pcb';

export type KicadBoardPresetId = 'sensor-carrier-4l' | 'motor-driver-2l' | 'ble-beacon-mini';

export interface KicadBoardPreset {
  readonly id: KicadBoardPresetId;
  readonly label: string;
  readonly summary: string;
  readonly source: string;
}

export interface KicadBoardSvgSegment {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface KicadBoardSvgCircle {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
}

export interface KicadBoardSvgRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface KicadBoardDiagram {
  readonly width: number;
  readonly height: number;
  readonly boardRect: KicadBoardSvgRect;
  readonly tracks: readonly KicadBoardSvgSegment[];
  readonly holes: readonly KicadBoardSvgCircle[];
  readonly vias: readonly KicadBoardSvgCircle[];
  readonly components: readonly KicadBoardSvgRect[];
}

export interface KicadPcbEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly title: string;
  readonly revision: string;
  readonly widthMM: number;
  readonly heightMM: number;
  readonly thicknessMM: number;
  readonly copperLayers: number;
  readonly trackCount: number;
  readonly viaCount: number;
  readonly holeCount: number;
  readonly componentCount: number;
  readonly boardBrepValid: boolean;
  readonly glbBytes: number;
  readonly diagram: KicadBoardDiagram;
  readonly imported: KicadPcbImportResult | null;
}

export interface KicadPcbBuildResult {
  readonly doc: StudioDoc;
  readonly volumeMM3: number;
  readonly faceCount: number;
  readonly boardName: string;
}

function makeKicadSource(opts: {
  readonly title: string;
  readonly rev: string;
  readonly width: number;
  readonly height: number;
  readonly thickness: number;
  readonly fourLayer: boolean;
  readonly slotCutout: boolean;
}): string {
  const x0 = 100;
  const y0 = 100;
  const x1 = x0 + opts.width;
  const y1 = y0 + opts.height;
  const innerLayers = opts.fourLayer
    ? `    (1 "In1.Cu" power)
    (2 "In2.Cu" signal)`
    : '';
  const innerStack = opts.fourLayer
    ? `      (layer "dielectric 1" (type "prepreg") (thickness 0.21))
      (layer "In1.Cu" (type "copper") (thickness 0.035))
      (layer "dielectric 2" (type "core") (thickness 1.0))
      (layer "In2.Cu" (type "copper") (thickness 0.035))
      (layer "dielectric 3" (type "prepreg") (thickness 0.21))`
    : `      (layer "dielectric 1" (type "core") (thickness ${Math.max(0.4, opts.thickness - 0.1).toFixed(2)}))`;
  const slot = opts.slotCutout
    ? `  (gr_rect (start ${x1 - 14} ${y0 + 14}) (end ${x1 - 8} ${y0 + 24}) (layer "Edge.Cuts") (width 0.12))`
    : '';

  return `(kicad_pcb (version 20240108) (generator "pcbnew") (generator_version "8.0")
  (general (thickness ${opts.thickness}))
  (title_block
    (title "${opts.title}")
    (rev "${opts.rev}")
    (company "BaroCSS Labs")
  )
  (layers
    (0 "F.Cu" signal)
${innerLayers}
    (31 "B.Cu" signal)
    (37 "F.Silkscreen" user "F.SilkS")
    (39 "F.Mask" user)
    (44 "Edge.Cuts" user)
    (47 "F.CrtYd" user)
    (49 "F.Fab" user)
  )
  (setup
    (stackup
      (layer "F.Mask" (type "Top Solder Mask") (thickness 0.01))
      (layer "F.Cu" (type "copper") (thickness 0.035))
${innerStack}
      (layer "B.Cu" (type "copper") (thickness 0.035))
      (layer "B.Mask" (type "Bottom Solder Mask") (thickness 0.01))
    )
  )
  (net 0 "")
  (net 1 "GND")
  (net 2 "+3V3")
  (net 3 "SPI_CLK")
  (gr_line (start ${x0} ${y0}) (end ${x1} ${y0}) (layer "Edge.Cuts") (width 0.12))
  (gr_line (start ${x1} ${y0}) (end ${x1} ${y1 - 3}) (layer "Edge.Cuts") (width 0.12))
  (gr_arc (start ${x1} ${y1 - 3}) (mid ${(x1 - 0.87868).toFixed(4)} ${(y1 - 0.87868).toFixed(4)}) (end ${x1 - 3} ${y1}) (layer "Edge.Cuts") (width 0.12))
  (gr_line (start ${x1 - 3} ${y1}) (end ${x0} ${y1}) (layer "Edge.Cuts") (width 0.12))
  (gr_line (start ${x0} ${y1}) (end ${x0} ${y0}) (layer "Edge.Cuts") (width 0.12))
${slot}
  (footprint "MountingHole:M3" (layer "F.Cu") (at ${x0 + 4} ${y0 + 4})
    (property "Reference" "MH1" (at 0 0))
    (pad "1" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2) (layers "*.Cu" "*.Mask"))
  )
  (footprint "MountingHole:M3" (layer "F.Cu") (at ${x1 - 4} ${y0 + 4})
    (property "Reference" "MH2" (at 0 0))
    (pad "1" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2) (layers "*.Cu" "*.Mask"))
  )
  (footprint "MountingHole:M3" (layer "F.Cu") (at ${x0 + 4} ${y1 - 4})
    (property "Reference" "MH3" (at 0 0))
    (pad "1" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2) (layers "*.Cu" "*.Mask"))
  )
  (footprint "Package_QFP:LQFP-32" (layer "F.Cu") (at ${x0 + opts.width * 0.45} ${y0 + opts.height * 0.5} 0)
    (property "Reference" "U1" (at 0 -5))
    (property "Value" "STM32F4" (at 0 5))
    (fp_rect (start -4 -4) (end 4 4) (layer "F.Fab") (width 0.12))
    (pad "1" smd rect (at -4.2 -1.5) (size 1.2 0.5) (layers "F.Cu" "F.Mask") (net 3 "SPI_CLK"))
    (pad "2" smd rect (at 4.2 1.5) (size 1.2 0.5) (layers "F.Cu" "F.Mask") (net 2 "+3V3"))
  )
  (footprint "Connector_USB:USB_C" (layer "F.Cu") (at ${x0 + opts.width * 0.3} ${y0 + 5.5} 0)
    (property "Reference" "J1" (at 0 -3))
    (property "Value" "USB_C" (at 0 3))
    (fp_rect (start -4.5 -3.0) (end 4.5 3.0) (layer "F.Fab") (width 0.1))
    (pad "S1" thru_hole circle (at -4.0 0) (size 1.6 1.6) (drill 0.9) (layers "*.Cu" "*.Mask"))
    (pad "S2" thru_hole circle (at 4.0 0) (size 1.6 1.6) (drill 0.9) (layers "*.Cu" "*.Mask"))
  )
  (segment (start ${x0 + 12} ${y0 + 12}) (end ${x0 + opts.width * 0.45} ${y0 + 12}) (width 0.35) (layer "F.Cu") (net 3))
  (segment (start ${x0 + opts.width * 0.45} ${y0 + 12}) (end ${x0 + opts.width * 0.45} ${y0 + opts.height * 0.5}) (width 0.35) (layer "F.Cu") (net 3))
  (segment (start ${x0 + 14} ${y1 - 9}) (end ${x1 - 12} ${y1 - 9}) (width 0.6) (layer "B.Cu") (net 2))
  (via (at ${x0 + opts.width * 0.45} ${y0 + 12}) (size 0.8) (drill 0.4) (layers "F.Cu" "B.Cu") (net 3))
  (via (at ${x0 + 18} ${y1 - 9}) (size 0.8) (drill 0.4) (layers "F.Cu" "B.Cu") (net 2))
)`;
}

export const KICAD_BOARD_PRESETS: readonly KicadBoardPreset[] = [
  {
    id: 'sensor-carrier-4l',
    label: 'Sensor Carrier 4L (60×40×1.6 mm)',
    summary: '4-layer FR4 board with rounded corner arc, internal slot cutout & 3×M3 drills',
    source: makeKicadSource({
      title: 'Sensor Carrier 4L',
      rev: '2.1',
      width: 60,
      height: 40,
      thickness: 1.6,
      fourLayer: true,
      slotCutout: true,
    }),
  },
  {
    id: 'motor-driver-2l',
    label: 'BLDC Motor Driver 2L (72×48×2.0 mm)',
    summary: '2-layer heavy-copper power controller board with USB-C & mounting holes',
    source: makeKicadSource({
      title: 'BLDC Motor Driver',
      rev: '1.4',
      width: 72,
      height: 48,
      thickness: 2.0,
      fourLayer: false,
      slotCutout: false,
    }),
  },
  {
    id: 'ble-beacon-mini',
    label: 'BLE Beacon Mini 2L (36×24×1.0 mm)',
    summary: 'Slim 1.0 mm FR4 IoT beacon board with MCU and mounting holes',
    source: makeKicadSource({
      title: 'BLE Beacon Mini',
      rev: '3.0',
      width: 36,
      height: 24,
      thickness: 1.0,
      fourLayer: false,
      slotCutout: false,
    }),
  },
];

const EMPTY_DIAGRAM: KicadBoardDiagram = {
  width: 224,
  height: 112,
  boardRect: { x: 24, y: 16, w: 176, h: 80 },
  tracks: [],
  holes: [],
  vias: [],
  components: [],
};

export function getKicadBoardPreset(id: KicadBoardPresetId): KicadBoardPreset {
  return KICAD_BOARD_PRESETS.find((p) => p.id === id) ?? KICAD_BOARD_PRESETS[0];
}

function buildKicadDiagram(imported: KicadPcbImportResult): KicadBoardDiagram {
  const width = 224;
  const height = 112;
  const padX = 16;
  const padY = 12;

  const { min, max } = imported.boundsMM;
  const spanX = Math.max(1e-3, max[0] - min[0]);
  const spanY = Math.max(1e-3, max[1] - min[1]);
  const scale = Math.min((width - padX * 2) / spanX, (height - padY * 2) / spanY);
  const drawnW = spanX * scale;
  const drawnH = spanY * scale;
  const ox = (width - drawnW) / 2;
  const oy = (height - drawnH) / 2;

  const mapCad = (cx: number, cy: number): [number, number] => [
    ox + (cx - min[0]) * scale,
    oy + (max[1] - cy) * scale,
  ];
  const [originX, originY] = imported.originOffsetMM;
  const mapRaw = (rx: number, ry: number): [number, number] =>
    mapCad(rx - originX, -(ry - originY));

  const tracks: KicadBoardSvgSegment[] = imported.raw.tracks.slice(0, 60).map((t) => {
    const [x1, y1] = mapRaw(t.start.x, t.start.y);
    const [x2, y2] = mapRaw(t.end.x, t.end.y);
    return { x1, y1, x2, y2 };
  });

  const holes: KicadBoardSvgCircle[] = imported.holes.slice(0, 40).map((h) => {
    const [cx, cy] = mapCad(h.centerMM[0], h.centerMM[1]);
    return { cx, cy, r: Math.max(1.8, (h.diameterMM / 2) * scale) };
  });

  const vias: KicadBoardSvgCircle[] = imported.raw.vias.slice(0, 40).map((v) => {
    const [cx, cy] = mapRaw(v.at.x, v.at.y);
    return { cx, cy, r: Math.max(1.4, (v.size / 2) * scale) };
  });

  const components: KicadBoardSvgRect[] = imported.components.slice(0, 20).map((c) => {
    const [x0, y0] = mapCad(c.bounds2D.min[0], c.bounds2D.max[1]);
    const [x1, y1] = mapCad(c.bounds2D.max[0], c.bounds2D.min[1]);
    return {
      x: Math.min(x0, x1),
      y: Math.min(y0, y1),
      w: Math.max(3, Math.abs(x1 - x0)),
      h: Math.max(3, Math.abs(y1 - y0)),
    };
  });

  return {
    width,
    height,
    boardRect: { x: ox, y: oy, w: drawnW, h: drawnH },
    tracks,
    holes,
    vias,
    components,
  };
}

export function evaluateKicadPcbSource(sourceText: string): KicadPcbEvalResult {
  try {
    const imported = importKicadPcb(sourceText, { includeParametricComponents: true });
    const glb = encodeKicadPcbGlb(imported);
    const { min, max } = imported.boundsMM;
    const copperLayers = imported.raw.layers.filter((l) => l.name.endsWith('.Cu')).length;

    return {
      valid: true,
      error: null,
      title: imported.raw.titleBlock.title || 'Untitled KiCad PCB',
      revision: imported.raw.titleBlock.revision || '1.0',
      widthMM: max[0] - min[0],
      heightMM: max[1] - min[1],
      thicknessMM: imported.thicknessMM,
      copperLayers: Math.max(1, copperLayers),
      trackCount: imported.raw.tracks.length,
      viaCount: imported.raw.vias.length,
      holeCount: imported.holes.length,
      componentCount: imported.components.length,
      boardBrepValid: imported.boardCheck.valid,
      glbBytes: glb.byteLength,
      diagram: buildKicadDiagram(imported),
      imported,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      title: 'Parse Error',
      revision: '—',
      widthMM: 0,
      heightMM: 0,
      thicknessMM: 0,
      copperLayers: 0,
      trackCount: 0,
      viaCount: 0,
      holeCount: 0,
      componentCount: 0,
      boardBrepValid: false,
      glbBytes: 0,
      diagram: EMPTY_DIAGRAM,
      imported: null,
    };
  }
}

export function buildKicadBoardStudioDoc(evalResult: KicadPcbEvalResult): KicadPcbBuildResult {
  if (!evalResult.valid || !evalResult.imported) {
    throw new Error(evalResult.error || 'No valid KiCad board to build.');
  }
  const boardName = evalResult.title.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 28) || 'kicad_pcb';
  const doc = withNode(emptyDoc(), {
    kind: 'base-feature',
    name: boardName,
    brep: evalResult.imported.boardBrep,
    units: 'mm',
  });
  const ev = evaluateDoc(doc, 1, 4, false);
  if (!ev.ok || !ev.bodies[0]) {
    throw new Error(ev.ok ? 'KiCad board produced no solid body.' : ev.error.detail);
  }
  return {
    doc,
    volumeMM3: ev.bodies[0].volume ?? 0,
    faceCount: ev.bodies[0].mesh.faces.length,
    boardName,
  };
}
