import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkPcbEnclosureClearance,
  analyzePcbThermalPath,
  routeWireHarness3D,
  computeEcadMcadSyncDiff,
  routeMultiBranchHarness3D,
  generateHarnessNailboardSvg,
  fitPlaneFromPointCloud,
  fitSphereFromPointCloud,
  computeScanDeviationHeatmap,
  fitCylinderRansac,
  generateIndustrialFlangeScanCloud,
  reconstructFlangeBrepFromScanCloud,
  renderScanDeviationHeatmapSvg,
  routePipe3D,
  STANDARD_PIPE_SPECS,
  routeSkidPipingNetwork,
  renderPipingIsometricSvg,
  rebaseToFloatingOrigin,
  clipElementsByStoreyElevation,
  detectBimMepClashes,
  exportIfc43Snippet,
} from '../src/index.ts';

test('#1565 ECAD-MCAD checks PCB enclosure clearance, thermal via path, and 3D wire harness bend radius', () => {
  const components = [
    { refDes: 'U1', minMM: [10, 10, 1.6], maxMM: [20, 20, 4.0], powerW: 2.5, maxJunctionTempC: 105 },
    { refDes: 'C12', minMM: [30, 10, 1.6], maxMM: [36, 16, 9.8] },
  ];
  const keepouts = [{ id: 'lid_inner', minMM: [0, 0, 10], maxMM: [50, 50, 12] }];
  const findings = checkPcbEnclosureClearance(components, keepouts, 1.0);
  assert.equal(findings.find(f => f.refDes === 'U1')?.pass, true);
  assert.equal(findings.find(f => f.refDes === 'C12')?.pass, false);

  const thermal = analyzePcbThermalPath(components[0], { viaCount: 16, ambientTempC: 25 });
  assert.equal(thermal.pass, true);
  assert.ok(thermal.estimatedTempC < 105 && thermal.estimatedTempC > 25);

  const harness = routeWireHarness3D({
    id: 'J1-J2',
    from: [0, 0, 5],
    waypoints: [[20, 0, 5], [20, 25, 5]],
    to: [20, 25, 20],
    outerDiameterMM: 3,
    minBendRadiusMM: 6,
  });
  assert.equal(harness.totalLengthMM, 60);
  assert.equal(harness.bendRadiusOk, true);

  // Bidirectional IDX/KiCad sync diff
  const sync = computeEcadMcadSyncDiff(
    {
      revision: 'ECAD-R1',
      widthMM: 100,
      heightMM: 64,
      thicknessMM: 1.6,
      mountingHoles: [{ id: 'MH1', xMM: 6, yMM: 6, diameterMM: 3.2 }],
      keepouts: [],
    },
    {
      revision: 'MCAD-R2',
      widthMM: 108,
      heightMM: 64,
      thicknessMM: 1.6,
      mountingHoles: [
        { id: 'MH1', xMM: 8, yMM: 6, diameterMM: 3.2 },
        { id: 'MH2', xMM: 100, yMM: 58, diameterMM: 3.2 },
      ],
      keepouts: [{ id: 'LID_RIB', minMM: [40, 0, 14], maxMM: [60, 64, 18] }],
    },
  );
  assert.equal(sync.inSync, false);
  assert.equal(sync.changes.length, 4);

  // 3-branch filleted wire harness with exact arc-length error < 0.5 mm and 0 bend radius violations
  const multi = routeMultiBranchHarness3D(
    'WH-CTRL-01',
    [35, 32, 12],
    [
      {
        branchId: 'BR-PWR',
        fromConnector: 'SPL-1',
        toConnector: 'J1_PWR',
        gaugeAwg: 16,
        colorHex: '#ef4444',
        waypoints: [[35, 32, 12], [65, 32, 12], [65, 10, 12], [88, 10, 8]],
        outerDiameterMM: 3.6,
        minBendRadiusMM: 8,
      },
      {
        branchId: 'BR-CAN',
        fromConnector: 'SPL-1',
        toConnector: 'J2_CAN',
        gaugeAwg: 22,
        colorHex: '#38bdf8',
        waypoints: [[35, 32, 12], [75, 32, 12], [95, 32, 8]],
        outerDiameterMM: 2.4,
        minBendRadiusMM: 6,
      },
      {
        branchId: 'BR-ENC',
        fromConnector: 'SPL-1',
        toConnector: 'J3_ENC',
        gaugeAwg: 24,
        colorHex: '#22c55e',
        waypoints: [[35, 32, 12], [60, 32, 12], [60, 54, 12], [86, 54, 8]],
        outerDiameterMM: 2.2,
        minBendRadiusMM: 6,
      },
    ],
    [{ id: 'HEATSINK', minMM: [40, 18, 2], maxMM: [54, 26, 10] }],
  );
  assert.equal(multi.allValid, true);
  assert.equal(multi.bendRadiusViolations, 0);
  assert.equal(multi.obstacleViolations, 0);
  assert.ok(multi.maxLengthErrorMM < 0.5, `arc len error ${multi.maxLengthErrorMM} >= 0.5 mm`);

  const svg = generateHarnessNailboardSvg(multi);
  assert.ok(svg.startsWith('<svg') && svg.includes('NAILBOARD') && svg.includes('J1_PWR') && svg.includes('J3_ENC'));
});

test('#1568 Reverse Engineering fits planes and spheres from noisy 3D scans with signed deviation heatmaps', () => {
  const planePts = [
    [0, 0, 5.01], [10, 0, 4.99], [10, 10, 5.00], [0, 10, 5.02], [5, 5, 4.98],
  ];
  const plane = fitPlaneFromPointCloud(planePts);
  assert.ok(Math.abs(Math.abs(plane.normal[2]) - 1) < 1e-2);
  assert.ok(plane.rmsErrorMM < 0.03);
  const heat = computeScanDeviationHeatmap(planePts, plane, 0.05);
  assert.equal(heat.inToleranceRatio, 1);

  // Sphere centered at (10, -5, 2), radius 12 mm
  const spherePts = [];
  for (let i = 0; i < 8; i++) {
    const phi = (i * Math.PI) / 4;
    spherePts.push([10 + 12 * Math.cos(phi), -5 + 12 * Math.sin(phi), 2]);
  }
  spherePts.push([10, -5, 14], [10, -5, -10]);
  const sphere = fitSphereFromPointCloud(spherePts);
  assert.ok(Math.abs(sphere.radiusMM - 12) < 1e-3);
  assert.ok(Math.hypot(sphere.center[0] - 10, sphere.center[1] + 5, sphere.center[2] - 2) < 1e-3);

  // RANSAC cylinder fitting with gross outlier spikes + full scan-to-B-Rep reconstruction
  const cylPts = [];
  for (let i = 0; i < 40; i++) {
    const th = (i * 2 * Math.PI) / 40;
    cylPts.push([25 * Math.cos(th), 25 * Math.sin(th), (i % 5) * 3]);
  }
  cylPts.push([40, 0, 5], [-38, 12, 8]); // gross outliers
  const cyl = fitCylinderRansac(cylPts, 0.1);
  assert.ok(Math.abs(cyl.radiusMM - 25) < 1e-2, `radius=${cyl.radiusMM}`);

  const cloud = generateIndustrialFlangeScanCloud({ pointCount: 50_000, noiseSigmaMM: 0.012, outlierRatio: 0.015 });
  const recon = reconstructFlangeBrepFromScanCloud(cloud, 0.05);
  assert.equal(recon.brepCheck.valid, true);
  assert.ok(recon.rmsDeviationMM < 0.05, `rms=${recon.rmsDeviationMM}`);
  assert.equal(recon.boltHoles.length, 4);
  assert.ok(recon.inToleranceRatio > 0.95);
  const svg = renderScanDeviationHeatmapSvg(recon);
  assert.ok(svg.startsWith('<svg') && svg.includes('SCAN-TO-BREP DEVIATION'));
});

test('#1573 Piping & HVAC auto-routes around obstacles with pressure drop and ISO spool segments', () => {
  const spec = { specId: 'DN25-SCH40', nominalDiameterMM: 25, wallThicknessMM: 3.38, minBendRadiusMM: 38, roughnessMM: 0.045 };
  const route = routePipe3D(
    [0, 0, 0],
    [200, 100, 0],
    spec,
    { obstacles: [{ id: 'pump_block', minMM: [80, -20, -20], maxMM: [120, 120, 40] }] },
  );
  assert.equal(route.collisionFree, true);
  assert.ok(route.totalLengthMM > 300);
  assert.ok(route.elbowCount >= 2);
  assert.ok(route.pressureDropPa > 0);

  // 22-branch industrial plant skid piping & HVAC network: 100% alignment, 0 clashes, <0.1mm cut-length error
  const obs = [{ id: 'PUMP-01', minMM: [220, 120, 0], maxMM: [340, 260, 180] }];
  const branches = [];
  for (let i = 0; i < 20; i++) {
    const y = 30 + (i % 5) * 240;
    const z = 260 + Math.floor(i / 5) * 200;
    branches.push({
      branchId: `BR-${i + 1}`,
      spoolTag: `SP-${String(i + 1).padStart(2, '0')}`,
      spec: i % 3 === 0 ? STANDARD_PIPE_SPECS['DN50-SCH40'] : i % 3 === 1 ? STANDARD_PIPE_SPECS['DN40-SCH40'] : STANDARD_PIPE_SPECS['DN25-SCH40'],
      start: [0, y, z],
      end: [620, y + 160, z + 100],
      startFitting: i % 2 === 0 ? 'flange-wn' : 'tee',
      endFitting: 'flange-wn',
    });
  }
  branches.push(
    { branchId: 'HVAC-01', spoolTag: 'DU-01', spec: STANDARD_PIPE_SPECS['HVAC-DUCT-120'], start: [0, 1200, 1260], end: [620, 1200, 1260], startFitting: 'flange-wn', endFitting: 'flange-wn' },
    { branchId: 'HVAC-02', spoolTag: 'DU-02', spec: STANDARD_PIPE_SPECS['HVAC-DUCT-120'], start: [300, 1200, 1260], end: [300, 40, 1260], startFitting: 'tee', endFitting: 'flange-wn' },
  );
  const net = routeSkidPipingNetwork('SKID-01', branches, obs);
  assert.equal(net.branchCount, 22);
  assert.equal(net.fittingAlignmentPct, 100);
  assert.equal(net.collisionCount, 0);
  assert.ok(net.maxCutLengthErrorMM < 0.1, `maxCutLengthErrorMM=${net.maxCutLengthErrorMM}`);
  const isoSvg = renderPipingIsometricSvg(net);
  assert.ok(isoSvg.startsWith('<svg') && isoSvg.includes('PIPING ISO'));
});

test('#1578 BIM / IFC 4.3 preserves sub-mm floating-origin precision at 500km UTM, clips storeys & detects MEP clashes', () => {
  const baseUTM = 500_000_000; // 500 km in mm
  const elements = [
    { globalId: 'BEAM_01', ifcClass: 'IfcBeam', discipline: 'structural', storeyName: 'Level 2', worldMinMM: [baseUTM, baseUTM, 3000], worldMaxMM: [baseUTM + 6000, baseUTM + 300, 3400] },
    { globalId: 'DUCT_01', ifcClass: 'IfcDuctSegment', discipline: 'mep', storeyName: 'Level 2', worldMinMM: [baseUTM + 2000, baseUTM - 500, 3150], worldMaxMM: [baseUTM + 2500, baseUTM + 1000, 3450] },
    { globalId: 'SLAB_01', ifcClass: 'IfcSlab', discipline: 'architectural', storeyName: 'Level 1', worldMinMM: [baseUTM, baseUTM, 0], worldMaxMM: [baseUTM + 6000, baseUTM + 6000, 250] },
  ];

  const frame = rebaseToFloatingOrigin(elements);
  assert.ok(frame.maxFloat32UlpsErrorMM < 1e-3, `expected sub-mm precision, got ${frame.maxFloat32UlpsErrorMM}`);

  const level2 = clipElementsByStoreyElevation(elements, 2800, 4000);
  assert.equal(level2.length, 2);

  const clashReport = detectBimMepClashes(elements, 1.0);
  assert.equal(clashReport.clashCount, 1);
  assert.equal(clashReport.clashes[0].elementA, 'BEAM_01');
  assert.equal(clashReport.clashes[0].elementB, 'DUCT_01');
  assert.equal(clashReport.clashes[0].penetrationMM, 250);

  const ifc = exportIfc43Snippet('HospitalWing', elements);
  assert.match(ifc, /IFC4X3_ADD2/);
  assert.match(ifc, /IFCDUCTSEGMENT\('DUCT_01'/);
});

test('#5184 ECAD-MCAD sync diff detects thickness & modified keepout bounds; harness deduplicates waypoints & validates splice connectivity', () => {
  const baseBoard = {
    revision: 'REV-1',
    widthMM: 80,
    heightMM: 50,
    thicknessMM: 1.6,
    mountingHoles: [{ id: 'MH1', xMM: 5, yMM: 5, diameterMM: 3.2 }],
    keepouts: [{ id: 'KO_CAP_ZONE', minMM: [0, 0, 18], maxMM: [80, 50, 25] }],
  };
  const rev2Board = {
    ...baseBoard,
    revision: 'REV-2',
    thicknessMM: 3.2,
    keepouts: [{ id: 'KO_CAP_ZONE', minMM: [0, 0, 3], maxMM: [80, 50, 4] }],
  };
  const diff = computeEcadMcadSyncDiff(baseBoard, rev2Board);
  assert.equal(diff.inSync, false);
  assert.equal(diff.changes.length, 2);
  assert.ok(diff.changes.some(c => c.domain === 'thickness' && c.action === 'modified' && c.targetId === 'BOARD_THICKNESS'));
  assert.ok(diff.changes.some(c => c.domain === 'keepout' && c.action === 'modified' && c.targetId === 'KO_CAP_ZONE'));

  // Identical boards remain in sync
  const sameDiff = computeEcadMcadSyncDiff(baseBoard, baseBoard);
  assert.equal(sameDiff.inSync, true);
  assert.equal(sameDiff.changes.length, 0);

  // Duplicate consecutive waypoint at a 90-deg corner must NOT bypass bend-radius check
  const dupCorner = routeWireHarness3D({
    id: 'DUP-90',
    from: [0, 0, 0],
    waypoints: [[20, 0, 0], [20, 0, 0]],
    to: [20, 20, 0],
    outerDiameterMM: 6,
    minBendRadiusMM: 25,
  });
  assert.equal(dupCorner.totalLengthMM, 40);
  assert.equal(dupCorner.bendCount, 1);
  assert.equal(dupCorner.minObservedBendRadiusMM, 10);
  assert.equal(dupCorner.bendRadiusOk, false);

  // Multi-branch harness rejects disconnected spliceNodeMM
  assert.throws(
    () =>
      routeMultiBranchHarness3D(
        'WH-BAD-SPLICE',
        [999, 999, 999],
        [
          {
            branchId: 'BR-1',
            fromConnector: 'SPL-1',
            toConnector: 'J1',
            gaugeAwg: 18,
            colorHex: '#ef4444',
            waypoints: [[0, 0, 0], [50, 0, 0], [50, 50, 0]],
            outerDiameterMM: 4,
            minBendRadiusMM: 10,
          },
        ],
      ),
    RangeError,
  );

  // Multi-branch harness also deduplicates duplicate corner waypoints
  const dupMulti = routeMultiBranchHarness3D(
    'WH-DUP-CORNER',
    [0, 0, 0],
    [
      {
        branchId: 'BR-DUP',
        fromConnector: 'SPL-1',
        toConnector: 'J1',
        gaugeAwg: 18,
        colorHex: '#ef4444',
        waypoints: [[0, 0, 0], [20, 0, 0], [20, 0, 0], [20, 20, 0]],
        outerDiameterMM: 6,
        minBendRadiusMM: 25,
      },
    ],
  );
  assert.equal(dupMulti.branches[0].bendRadiusOk, false);
  assert.equal(dupMulti.bendRadiusViolations, 1);
  assert.equal(dupMulti.allValid, false);
});

test('#5183 BIM clash detection includes intra-discipline hard clashes by default and IFC4X3 export satisfies 9-attribute arity, geometry & STEP-P21 escaping', () => {
  const elements = [
    { globalId: 'B1', ifcClass: 'IfcBeam', discipline: 'structural', storeyName: "Level'02", worldMinMM: [0, 0, 3000], worldMaxMM: [6000, 400, 3600] },
    { globalId: 'C1', ifcClass: 'IfcColumn', discipline: 'structural', storeyName: "Level'02", worldMinMM: [2800, 0, 0], worldMaxMM: [3200, 400, 3400] },
    { globalId: 'D1', ifcClass: 'IfcDuctSegment', discipline: 'mep', storeyName: "Level'02", worldMinMM: [1000, -500, 3100], worldMaxMM: [1500, 1500, 3450] },
    { globalId: 'P1', ifcClass: 'IfcPipeSegment', discipline: 'mep', storeyName: "Level'02", worldMinMM: [1150, -500, 3200], worldMaxMM: [1300, 1500, 3350] },
  ];

  // Default: detects both intra-discipline (B1-C1 400mm, D1-P1 150mm) and cross-discipline clashes
  const full = detectBimMepClashes(elements);
  const b1c1 = full.clashes.find(c => c.elementA === 'B1' && c.elementB === 'C1');
  const d1p1 = full.clashes.find(c => c.elementA === 'D1' && c.elementB === 'P1');
  assert.ok(b1c1, 'structural:structural B1-C1 clash must be detected');
  assert.equal(b1c1.disciplinePair, 'structural:structural');
  assert.equal(b1c1.penetrationMM, 400);
  assert.ok(d1p1, 'mep:mep D1-P1 clash must be detected');
  assert.equal(d1p1.disciplinePair, 'mep:mep');
  assert.equal(d1p1.penetrationMM, 150);

  // Opt-in crossDisciplineOnly filters intra-discipline pairs
  const crossOnly = detectBimMepClashes(elements, 1.0, { crossDisciplineOnly: true });
  assert.equal(crossOnly.clashes.some(c => c.disciplinePair === 'structural:structural'), false);
  assert.equal(crossOnly.clashes.some(c => c.disciplinePair === 'mep:mep'), false);
  assert.equal(crossOnly.clashCount, 2);

  // ISO 16739-1 IFC4X3_ADD2 export: escaped quotes, 9 attributes, placement/solid geometry, storey containment
  const step = exportIfc43Snippet("Tower'A_Phase1.ifc", elements);
  assert.ok(step.includes("FILE_NAME('Tower''A_Phase1.ifc',"), 'embedded single quote in FILE_NAME must be doubled');
  assert.ok(step.includes("IFCBUILDINGSTOREY('STOREY_1',$,'Level''02'"), 'storey must be emitted with escaped single quote');
  assert.ok(step.includes('IFCRELCONTAINEDINSPATIALSTRUCTURE('), 'spatial containment relation must be emitted');
  assert.ok(step.includes('IFCLOCALPLACEMENT('), 'local placement must be emitted');
  assert.ok(step.includes('IFCRECTANGLEPROFILEDEF(.AREA.,$,$,6000.,400.)'), 'beam profile dimensions must match worldMaxMM - worldMinMM');
  assert.ok(step.includes('IFCEXTRUDEDAREASOLID('), 'extruded solid must be emitted');

  // Verify every IFC product entity has exactly 9 explicit attributes ending with .NOTDEFINED.
  const productLines = step
    .split('\n')
    .filter(l => /^#\d+=IFC(WALL|SLAB|BEAM|COLUMN|PIPESEGMENT|DUCTSEGMENT)\(/.test(l));
  assert.equal(productLines.length, 4);
  for (const line of productLines) {
    const inner = line.slice(line.indexOf('(') + 1, line.lastIndexOf(')'));
    const attrs = inner.split(',');
    assert.equal(attrs.length, 9, `expected 9 IFC4X3 attributes on ${line}, got ${attrs.length}`);
    assert.equal(attrs[8], '.NOTDEFINED.');
  }
});

test('#5172 routeSkidPipingNetwork & routePipe3D compute exact CoG, enforce minBendRadiusMM setback, find lateral detours, detect pipe-to-pipe clashes, and apply roughnessMM', () => {
  // 1) Exact segment-length-weighted midpoint CoG on 1000 mm straight pipe -> [500, 0, 0]
  const skid1 = routeSkidPipingNetwork('S1', [
    {
      branchId: 'B1',
      spoolTag: 'SP1',
      spec: STANDARD_PIPE_SPECS['DN50-SCH40'],
      start: [0, 0, 0],
      end: [1000, 0, 0],
      startFitting: 'flange-wn',
      endFitting: 'flange-wn',
    },
  ]);
  assert.deepEqual(skid1.centerOfGravityMM, [500, 0, 0]);

  // L-shaped pipe [0,0,0]->[1000,0,0]->[1000,1000,0]: weighted centroid = [750, 250, 0]
  const skidL = routeSkidPipingNetwork('SL', [
    {
      branchId: 'BL',
      spoolTag: 'SPL',
      spec: STANDARD_PIPE_SPECS['DN50-SCH40'],
      start: [0, 0, 0],
      end: [1000, 1000, 0],
      startFitting: 'flange-wn',
      endFitting: 'flange-wn',
    },
  ]);
  assert.deepEqual(skidL.centerOfGravityMM, [750, 250, 0]);

  // 2) Short jog [0,0,0]->[30,30,0] with DN50-SCH40 (R=76.2mm) cannot fit elbow -> negative cut & fittingsAligned: false
  const shortJog = routeSkidPipingNetwork('S-SHORT', [
    {
      branchId: 'BS',
      spoolTag: 'SPS',
      spec: STANDARD_PIPE_SPECS['DN50-SCH40'],
      start: [0, 0, 0],
      end: [30, 30, 0],
      startFitting: 'flange-wn',
      endFitting: 'flange-wn',
    },
  ]);
  assert.equal(shortJog.branches[0].fittingsAligned, false);
  assert.equal(shortJog.fittingAlignmentPct, 0);
  assert.ok(shortJog.branches[0].straightCutLengthsMM.every((c) => c < 0), `expected negative cuts, got ${shortJog.branches[0].straightCutLengthsMM}`);
  assert.ok(Math.abs(shortJog.branches[0].straightCutLengthsMM[0] - (30 - 76.2)) < 1e-3);

  // 3) Horizontal lateral ±Y detour around floor-to-ceiling column under overhead tray
  const lateralRoute = routePipe3D(
    [0, 0, 0],
    [200, 0, 0],
    STANDARD_PIPE_SPECS['DN25-SCH40'],
    {
      obstacles: [
        { id: 'COLUMN', minMM: [80, -20, -500], maxMM: [120, 20, 500] },
        { id: 'TRAY', minMM: [-50, -300, 50], maxMM: [250, 300, 120] },
      ],
    },
  );
  assert.equal(lateralRoute.collisionFree, true, 'must find collision-free lateral ±Y detour around column');
  assert.ok(lateralRoute.centerlineMM.every((p) => Math.abs(p[2]) < 1e-6), 'lateral detour should stay at z=0');

  // 4) Inter-branch pipe-to-pipe clash detection: two DN50 pipes crossing at (100, 0, 0)
  const skidCross = routeSkidPipingNetwork('S2', [
    {
      branchId: 'BX',
      spoolTag: 'SPX',
      spec: STANDARD_PIPE_SPECS['DN50-SCH40'],
      start: [0, 0, 0],
      end: [200, 0, 0],
      startFitting: 'flange-wn',
      endFitting: 'flange-wn',
    },
    {
      branchId: 'BY',
      spoolTag: 'SPY',
      spec: STANDARD_PIPE_SPECS['DN50-SCH40'],
      start: [100, -100, 0],
      end: [100, 100, 0],
      startFitting: 'flange-wn',
      endFitting: 'flange-wn',
    },
  ]);
  assert.ok(skidCross.collisionCount >= 1, `expected inter-branch clash >= 1, got ${skidCross.collisionCount}`);

  // 5) Darcy-Weisbach pressure drop responds quantitatively to roughnessMM via Haaland friction factor
  const dp0 = routePipe3D([0, 0, 0], [10000, 0, 0], { ...STANDARD_PIPE_SPECS['DN25-SCH40'], roughnessMM: 0 }).pressureDropPa;
  const dp5 = routePipe3D([0, 0, 0], [10000, 0, 0], { ...STANDARD_PIPE_SPECS['DN25-SCH40'], roughnessMM: 5 }).pressureDropPa;
  assert.ok(dp5 > dp0 * 4, `expected rough pipe dp5 (${dp5} Pa) >> smooth pipe dp0 (${dp0} Pa)`);
});

test('#5178 reconstructFlangeBrepFromScanCloud and fitCylinderRansac are invariant to arbitrary 3D translation and rotation', () => {
  // 1) Translated 100k industrial flange scan cloud (+120, +80, +50 mm)
  const translated = generateIndustrialFlangeScanCloud({ pointCount: 100_000, noiseSigmaMM: 0.014, outlierRatio: 0.015 });
  for (let i = 0; i < translated.length; i += 3) {
    translated[i] += 120;
    translated[i + 1] += 80;
    translated[i + 2] += 50;
  }
  const reconT = reconstructFlangeBrepFromScanCloud(translated, 0.05);
  assert.equal(reconT.brepCheck.valid, true);
  assert.ok(Math.abs(reconT.outerCylinder.radiusMM - 44.0) < 0.15, `outerR=${reconT.outerCylinder.radiusMM}`);
  assert.ok(Math.abs(reconT.innerBoreCylinder.radiusMM - 15.0) < 0.15, `innerR=${reconT.innerBoreCylinder.radiusMM}`);
  assert.equal(reconT.boltHoles.length, 4, `expected 4 bolt holes, got ${reconT.boltHoles.length}`);
  assert.ok(Math.hypot(reconT.outerCylinder.centerXY[0] - 120, reconT.outerCylinder.centerXY[1] - 80) < 0.2);
  assert.ok(reconT.rmsDeviationMM < 0.03, `rms=${reconT.rmsDeviationMM}`);
  assert.ok(reconT.inToleranceRatio > 0.95, `inTol=${reconT.inToleranceRatio}`);

  // 2) Tilted (30 deg around X) + translated (+50, -30, +40 mm) flange scan cloud
  const tilted = generateIndustrialFlangeScanCloud({ pointCount: 60_000, noiseSigmaMM: 0.012, outlierRatio: 0.01 });
  const c30 = Math.cos(Math.PI / 6), s30 = Math.sin(Math.PI / 6);
  for (let i = 0; i < tilted.length; i += 3) {
    const x = tilted[i], y = tilted[i + 1], z = tilted[i + 2];
    tilted[i] = x + 50;
    tilted[i + 1] = c30 * y - s30 * z - 30;
    tilted[i + 2] = s30 * y + c30 * z + 40;
  }
  const reconR = reconstructFlangeBrepFromScanCloud(tilted, 0.05);
  assert.equal(reconR.brepCheck.valid, true);
  assert.ok(Math.abs(reconR.outerCylinder.radiusMM - 44.0) < 0.2, `tilted outerR=${reconR.outerCylinder.radiusMM}`);
  assert.ok(Math.abs(reconR.innerBoreCylinder.radiusMM - 15.0) < 0.2, `tilted innerR=${reconR.innerBoreCylinder.radiusMM}`);
  assert.equal(reconR.boltHoles.length, 4, `tilted holes=${reconR.boltHoles.length}`);
  assert.ok(reconR.rmsDeviationMM < 0.03, `tilted rms=${reconR.rmsDeviationMM}`);

  // 3) fitCylinderRansac on X-axis cylinder (R = 20 mm) & tilted 3D cylinder (axis [0, 0.6, 0.8], R = 18 mm)
  const xCylPts = [];
  for (let i = 0; i < 60; i++) {
    const th = (i * 2 * Math.PI) / 60;
    const xPos = (i % 6) * 15 - 30;
    xCylPts.push([xPos, 10 + 20 * Math.cos(th), -5 + 20 * Math.sin(th)]);
  }
  xCylPts.push([0, 45, 0], [10, -25, 18]); // outliers
  const fitX = fitCylinderRansac(xCylPts, 0.1);
  assert.ok(Math.abs(fitX.axis[0]) > 0.999, `expected X-axis, got ${JSON.stringify(fitX.axis)}`);
  assert.ok(Math.abs(fitX.radiusMM - 20.0) < 0.05, `X-cyl radius=${fitX.radiusMM}`);
  assert.ok(fitX.rmsErrorMM < 0.05, `X-cyl rms=${fitX.rmsErrorMM}`);
  assert.ok(fitX.inlierRatio > 0.9);

  const tiltCylPts = [];
  // Orthonormal basis for axis a = [0, 0.6, 0.8]: u = [1, 0, 0], v = [0, -0.8, 0.6]
  for (let i = 0; i < 60; i++) {
    const th = (i * 2 * Math.PI) / 60;
    const s = (i % 6) * 12;
    const ru = 18 * Math.cos(th), rv = 18 * Math.sin(th);
    tiltCylPts.push([
      5 + ru,
      -4 + 0.6 * s - 0.8 * rv,
      12 + 0.8 * s + 0.6 * rv,
    ]);
  }
  const fitTilt = fitCylinderRansac(tiltCylPts, 0.1);
  const axisDot = Math.abs(fitTilt.axis[1] * 0.6 + fitTilt.axis[2] * 0.8);
  assert.ok(axisDot > 0.999, `expected axis [0,0.6,0.8], got ${JSON.stringify(fitTilt.axis)}`);
  assert.ok(Math.abs(fitTilt.radiusMM - 18.0) < 0.05, `tilted radius=${fitTilt.radiusMM}`);
  assert.ok(fitTilt.rmsErrorMM < 0.05);

  // 3b) Tilted [0.6, 0.8, 0] R=14.5 mm cylinder: 200 inliers across 5 rings (h in [-25, +25]) + 50 asymmetric gross outliers
  // Orthonormal basis for axis a = [0.6, 0.8, 0]: u = [-0.8, 0.6, 0], v = [0, 0, 1]
  const noisyTiltPts = [];
  for (let ring = 0; ring < 5; ring++) {
    const s = -25 + ring * 12.5;
    for (let k = 0; k < 40; k++) {
      const th = (k * 2 * Math.PI) / 40;
      const ru = 14.5 * Math.cos(th), rv = 14.5 * Math.sin(th);
      noisyTiltPts.push([
        15 + 0.6 * s - 0.8 * ru,
        -20 + 0.8 * s + 0.6 * ru,
        8 + rv,
      ]);
    }
  }
  for (let i = 0; i < 50; i++) {
    noisyTiltPts.push([200 + 2 * i, -150 + i, 180 - 1.5 * i]); // 20% asymmetric gross outliers
  }
  const fitNoisyTilt = fitCylinderRansac(noisyTiltPts, 0.1);
  const noisyAxisDot = Math.abs(fitNoisyTilt.axis[0] * 0.6 + fitNoisyTilt.axis[1] * 0.8);
  assert.ok(noisyAxisDot > 0.999, `expected axis [0.6,0.8,0], got ${JSON.stringify(fitNoisyTilt.axis)}`);
  assert.ok(Math.abs(fitNoisyTilt.radiusMM - 14.5) < 0.05, `noisy tilted radius=${fitNoisyTilt.radiusMM}`);
  assert.ok(fitNoisyTilt.inlierRatio >= 0.78, `expected inlierRatio >= 0.78, got ${fitNoisyTilt.inlierRatio}`);

  // 3c) Same 5-ring tilted cylinder with 50 symmetric gross outliers 60 mm away
  const symOutlierPts = noisyTiltPts.slice(0, 200);
  for (let i = 0; i < 50; i++) {
    const phi = (i * 2 * Math.PI) / 50;
    const sign = i % 2 === 0 ? 1 : -1;
    symOutlierPts.push([15 + 60 * Math.cos(phi), -20 + 60 * Math.sin(phi), 8 + sign * 60 * 0.5]);
  }
  const fitSymTilt = fitCylinderRansac(symOutlierPts, 0.1);
  const symAxisDot = Math.abs(fitSymTilt.axis[0] * 0.6 + fitSymTilt.axis[1] * 0.8);
  assert.ok(symAxisDot > 0.999, `60mm symmetric outlier axis=${JSON.stringify(fitSymTilt.axis)}`);
  assert.ok(Math.abs(fitSymTilt.radiusMM - 14.5) < 0.05, `60mm symmetric outlier radius=${fitSymTilt.radiusMM}`);
  assert.ok(fitSymTilt.inlierRatio >= 0.78, `60mm symmetric outlier inlierRatio=${fitSymTilt.inlierRatio}`);

  // 4) Non-finite guards (including non-strided NaN at odd index in N=50,000 cloud where stride=2)
  assert.throws(() => fitCylinderRansac([[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0], [NaN, 0, 0]]), RangeError);
  const badCloud = new Float32Array(150);
  badCloud[0] = Number.POSITIVE_INFINITY;
  assert.throws(() => reconstructFlangeBrepFromScanCloud(badCloud), RangeError);
  const oddNanCloud = generateIndustrialFlangeScanCloud({ pointCount: 50_000 });
  oddNanCloud[3] = Number.NaN; // index 1 (odd), skipped by Pass 1 stride=2, caught in Pass 2
  assert.throws(() => reconstructFlangeBrepFromScanCloud(oddNanCloud), RangeError);
});
