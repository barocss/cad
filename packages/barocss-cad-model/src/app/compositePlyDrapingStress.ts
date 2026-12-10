// #1581: Composite CFRP Ply Layup, Doubly-Curved Fairing Kinematic Draping, Dart Relief & Flat Pattern Stress Fixture

import {
  checkBrep,
  evaluateCadPart,
  loftSolid,
  type Brep,
} from '@barocss/cad';
import {
  buildCompositePlyDropOffSchedule,
  evaluateCompositeLaminateAbd,
  exportLaserProjectionContours,
  exportPlyFlatPatternsDxf,
  renderCompositeDrapingHeatmapSvg,
  simulatePinJointedDraping,
  type CompositePlySpec,
  type CompositePlyZoneSpec,
  type LaminateAbdSummary,
  type PinJointedDrapingResult,
} from '@barocss/cad-cae';
import type { StudioDoc } from '../doc/types';

export type CompositeDrapingPreset = 'fairing-dart-relieved' | 'fairing-raw-wrinkled' | 'bias-45-ply';

export interface CompositeDrapingPresetSpec {
  readonly id: CompositeDrapingPreset;
  readonly label: string;
  readonly rosetteAngleDeg: number;
  readonly domeHeightMM: number;
  readonly dartReliefEnabled: boolean;
}

export const COMPOSITE_DRAPING_PRESETS: Readonly<Record<CompositeDrapingPreset, CompositeDrapingPresetSpec>> = {
  'fairing-dart-relieved': {
    id: 'fairing-dart-relieved',
    label: 'CFRP Fairing (Dart Relief)',
    rosetteAngleDeg: 0,
    domeHeightMM: 112,
    dartReliefEnabled: true,
  },
  'fairing-raw-wrinkled': {
    id: 'fairing-raw-wrinkled',
    label: 'Raw Uncut (Wrinkle Alert)',
    rosetteAngleDeg: 0,
    domeHeightMM: 112,
    dartReliefEnabled: false,
  },
  'bias-45-ply': {
    id: 'bias-45-ply',
    label: '±45° Bias Weave',
    rosetteAngleDeg: 45,
    domeHeightMM: 98,
    dartReliefEnabled: true,
  },
};

export interface CompositePlyDrapingSuiteResult {
  readonly preset: CompositeDrapingPreset;
  readonly abdRoot: LaminateAbdSummary;
  readonly zones: readonly CompositePlyZoneSpec[];
  readonly rawDrape: PinJointedDrapingResult;
  readonly activeDrape: PinJointedDrapingResult;
  readonly dxfPlyCount: number;
  readonly dxfPerimeterMM: number;
  readonly laserContourCount: number;
  readonly solidCount: number;
  readonly validWatertightSolids: number;
  readonly heatmapSvg: string;
  readonly negativeControlsPassed: number;
  readonly qualified: boolean;
  readonly doc: StudioDoc;
}

function makeBoxBrep(
  id: string,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  z0: number,
  height: number,
): Brep {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'rectangle', min: [minX, minY], max: [maxX, maxY] },
      { id: `${id}_ex`, kind: 'extrude', sketch: `${id}_sk`, height, from: z0 },
    ],
  }).outputs[0].brep;
}

function makeCylinderZBrep(id: string, cx: number, cy: number, radius: number, z0: number, height: number): Brep {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'circle', center: [cx, cy], radius },
      { id: `${id}_ex`, kind: 'extrude', sketch: `${id}_sk`, height, from: z0 },
    ],
  }).outputs[0].brep;
}

function makeEllipticLoftShell(
  id: string,
  name: string,
  stations: readonly { readonly z: number; readonly rx: number; readonly ry: number }[],
): Brep {
  return loftSolid({
    id,
    name,
    smooth: false,
    sections: stations.map(st => ({
      profile: {
        kind: 'ellipse' as const,
        center: [0, 0] as readonly [number, number],
        radii: [st.rx, st.ry] as readonly [number, number],
        direction: 'ccw' as const,
      },
      frame: {
        origin: [0, 0, st.z] as readonly [number, number, number],
        xAxis: [1, 0, 0] as readonly [number, number, number],
        yAxis: [0, 1, 0] as readonly [number, number, number],
      },
    })),
  }).brep;
}

/**
 * Builds a sleek, grounded, doubly-curved CFRP Aerospace Nose Fairing & Multi-Zone Ply Drop-Off
 * 3D B-Rep Assembly seated flush on an autoclave layup tooling plate (11 watertight NURBS solids).
 */
export function buildCompositeFairingStudioDoc(
  domeHeightMM: number,
): { readonly doc: StudioDoc; readonly solidCount: number; readonly validWatertightSolids: number } {
  const baseZ = 10;
  const hScale = domeHeightMM / 112;
  const z1 = baseZ + 14 * hScale;
  const z2 = baseZ + 44 * hScale;
  const z3 = baseZ + 76 * hScale;
  const z4 = baseZ + 98 * hScale;
  const zApex = baseZ + domeHeightMM;

  const solids: { name: string; brep: Brep }[] = [
    // Grounded Autoclave CFRP Layup Tooling Plate (z = 0..10)
    {
      name: 'Autoclave Layup Tooling Plate',
      brep: makeBoxBrep('tooling_plate', -185, -142, 185, 142, 0, baseZ),
    },
    // 4 Corner Tooling Vacuum-Bag Indexing Pins seated flush on plate
    { name: 'Indexing Pin FL', brep: makeCylinderZBrep('pin_fl', -164, -122, 8, baseZ, 18) },
    { name: 'Indexing Pin FR', brep: makeCylinderZBrep('pin_fr', 164, -122, 8, baseZ, 18) },
    { name: 'Indexing Pin BL', brep: makeCylinderZBrep('pin_bl', -164, 122, 8, baseZ, 18) },
    { name: 'Indexing Pin BR', brep: makeCylinderZBrep('pin_br', 164, 122, 8, baseZ, 18) },

    // Zone 1: Root Mounting Flange Pad-Up (16-Ply [0/±45/90]2s, 4.0 mm thick rim) — smooth multi-station elliptic loft
    {
      name: 'Zone 1 Root Flange (16-Ply 4.0mm)',
      brep: makeEllipticLoftShell('zone1_root', 'zone1_root', [
        { z: baseZ, rx: 158, ry: 118 },
        { z: baseZ + 7 * hScale, rx: 154, ry: 115 },
        { z: z1, rx: 148, ry: 110 },
      ]),
    },
    // Zone 2: Mid-Body Aero Fairing Shell (10-Ply 1:20 Taper Drop-Off, 2.5 mm) — 5-station elliptic curved fairing
    {
      name: 'Zone 2 Mid Fairing (10-Ply 2.5mm)',
      brep: makeEllipticLoftShell('zone2_mid', 'zone2_mid', [
        { z: z1, rx: 142, ry: 105 },
        { z: baseZ + 29 * hScale, rx: 133, ry: 98 },
        { z: z2, rx: 121, ry: 89 },
        { z: baseZ + 60 * hScale, rx: 106, ry: 78 },
        { z: z3, rx: 88, ry: 65 },
      ]),
    },
    // Zone 3: Nose Crown Doubly-Curved CFRP Dome (6-Ply 1.5 mm) — 5-station aerodynamic dome
    {
      name: 'Zone 3 Nose Crown (6-Ply 1.5mm)',
      brep: makeEllipticLoftShell('zone3_crown', 'zone3_crown', [
        { z: z3, rx: 83, ry: 61 },
        { z: baseZ + 87 * hScale, rx: 69, ry: 51 },
        { z: z4, rx: 52, ry: 38 },
        { z: baseZ + 106 * hScale, rx: 33, ry: 24 },
        { z: zApex, rx: 14, ry: 10 },
      ]),
    },
    // Rosette 0°/90° Fiber Orientation Datum Cap seated flush on crown apex
    {
      name: 'Rosette 0° Warp Axis Bar',
      brep: makeBoxBrep('rosette_warp', -11, -1.6, 11, 1.6, zApex, 2.5),
    },
    {
      name: 'Rosette 90° Weft Axis Bar',
      brep: makeBoxBrep('rosette_weft', -1.6, -8, 1.6, 8, zApex, 2.5),
    },
    // Longitudinal Tooling Reference Alignment Key seated flush on tooling plate front edge
    {
      name: 'Laser Projector Datum Rail',
      brep: makeBoxBrep('laser_datum_rail', -95, -138, 95, -126, baseZ, 8),
    },
  ];

  let validWatertightSolids = 0;
  for (const s of solids) {
    if (checkBrep(s.brep).valid) validWatertightSolids += 1;
  }

  const outputs: Record<string, { node: number; side: 'solid' }> = {};
  const nodes = solids.map((s, idx) => {
    outputs[`fairing_${idx}`] = { node: idx, side: 'solid' };
    return {
      kind: 'base-feature' as const,
      id: `n${idx}`,
      name: s.name,
      brep: s.brep,
      units: 'mm' as const,
    };
  });

  const doc: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: solids.length,
    units: 'mm',
    parameters: {},
    nodes,
    outputs,
  };

  return { doc, solidCount: solids.length, validWatertightSolids };
}

export function runCompositePlyDrapingSuite(
  preset: CompositeDrapingPreset = 'fairing-dart-relieved',
): CompositePlyDrapingSuiteResult {
  const spec = COMPOSITE_DRAPING_PRESETS[preset];

  const rootAngles = [0, 45, -45, 90, 0, 45, -45, 90, 90, -45, 45, 0, 90, -45, 45, 0];
  const rootPlies: CompositePlySpec[] = rootAngles.map((angleDeg, i) => ({
    plyId: `P${i + 1}`,
    angleDeg,
    thicknessMM: 0.25,
    zoneId: i < 3 || i >= 13 ? 'ZONE-CROWN' : i < 5 || i >= 11 ? 'ZONE-MID' : 'ZONE-ROOT',
  }));

  const abdRoot = evaluateCompositeLaminateAbd(rootPlies);
  const zones = buildCompositePlyDropOffSchedule([
    { zoneId: 'ZONE-ROOT', label: 'Zone 1 Root Flange', anglesDeg: rootAngles, plyThicknessMM: 0.25, rampLengthMM: 42 },
    { zoneId: 'ZONE-MID', label: 'Zone 2 Mid Fairing', anglesDeg: [0, 45, -45, 90, 0, 0, 90, -45, 45, 0], plyThicknessMM: 0.25, rampLengthMM: 34 },
    { zoneId: 'ZONE-CROWN', label: 'Zone 3 Nose Crown', anglesDeg: [0, 45, -45, -45, 45, 0], plyThicknessMM: 0.25, rampLengthMM: 24 },
  ]);

  // Baseline raw uncut draping (detects >35 deg wrinkles & proposes darts)
  const rawDrape = simulatePinJointedDraping({
    halfLengthMM: 158,
    halfWidthMM: 118,
    domeHeightMM: spec.domeHeightMM,
    gridHalfSteps: 8,
    rosetteAngleDeg: spec.rosetteAngleDeg,
    lockAngleDeg: 35,
    dartReliefEnabled: false,
  });

  // Active preset draping (with dart relief when enabled)
  const activeDrape = spec.dartReliefEnabled
    ? simulatePinJointedDraping({
        halfLengthMM: 158,
        halfWidthMM: 118,
        domeHeightMM: spec.domeHeightMM,
        gridHalfSteps: 8,
        rosetteAngleDeg: spec.rosetteAngleDeg,
        lockAngleDeg: 35,
        dartReliefEnabled: true,
      })
    : rawDrape;

  // Export CNC Ply Cutter DXF & Laser Projection 3D Guide Contours for 4 unique ply angles
  const dxf = exportPlyFlatPatternsDxf(
    [0, 45, -45, 90].map((ang, idx) => ({
      plyId: `PLY_${idx + 1}`,
      angleDeg: ang,
      boundary2D: activeDrape.flatBoundary2D,
    })),
  );
  const laserGuides = exportLaserProjectionContours(
    rootPlies,
    { originMM: [0, 0, 10 + spec.domeHeightMM], warpAxis: [1, 0, 0], normalAxis: [0, 0, 1] },
    activeDrape,
  );

  // Negative controls:
  // 1. Empty ply stack rejected
  // 2. Uncut steep dome MUST detect locking-angle wrinkles (>35 deg)
  let negativeControlsPassed = 0;
  try {
    evaluateCompositeLaminateAbd([]);
  } catch {
    negativeControlsPassed += 1;
  }
  if (!rawDrape.drapingFeasible && rawDrape.wrinkledCellCount > 0 && rawDrape.dartProposals.length >= 2) {
    negativeControlsPassed += 1;
  }

  const { doc, solidCount, validWatertightSolids } = buildCompositeFairingStudioDoc(spec.domeHeightMM);
  const heatmapSvg = renderCompositeDrapingHeatmapSvg(activeDrape, {
    title: `DRAPING SHEAR · ${spec.rosetteAngleDeg}° ${spec.dartReliefEnabled ? '(DART RELIEVED)' : '(RAW)'}`,
  });

  const qualified =
    abdRoot.symmetric
    && abdRoot.balanced
    && abdRoot.BMaxAbs === 0
    && zones.every(z => z.dropOffValid)
    && activeDrape.elapsedMs < 500
    && activeDrape.areaConservationErrorPct < 1.0
    && (!spec.dartReliefEnabled || activeDrape.drapingFeasible)
    && dxf.plyCount === 4
    && laserGuides.length === 16
    && negativeControlsPassed === 2
    && validWatertightSolids === solidCount
    && solidCount === 11;

  return {
    preset,
    abdRoot,
    zones,
    rawDrape,
    activeDrape,
    dxfPlyCount: dxf.plyCount,
    dxfPerimeterMM: dxf.totalCutPerimeterMM,
    laserContourCount: laserGuides.length,
    solidCount,
    validWatertightSolids,
    heatmapSvg,
    negativeControlsPassed,
    qualified,
    doc,
  };
}
