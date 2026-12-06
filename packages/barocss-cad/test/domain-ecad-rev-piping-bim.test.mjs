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
} from '../dist/index.js';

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
    const y = 30 + (i % 5) * 85;
    const z = 260 + Math.floor(i / 5) * 90;
    branches.push({
      branchId: `BR-${i + 1}`,
      spoolTag: `SP-${String(i + 1).padStart(2, '0')}`,
      spec: i % 3 === 0 ? STANDARD_PIPE_SPECS['DN50-SCH40'] : i % 3 === 1 ? STANDARD_PIPE_SPECS['DN40-SCH40'] : STANDARD_PIPE_SPECS['DN25-SCH40'],
      start: [0, y, z],
      end: [620, y + 35, z + 20],
      startFitting: i % 2 === 0 ? 'flange-wn' : 'tee',
      endFitting: 'flange-wn',
    });
  }
  branches.push(
    { branchId: 'HVAC-01', spoolTag: 'DU-01', spec: STANDARD_PIPE_SPECS['HVAC-DUCT-120'], start: [0, 460, 620], end: [620, 460, 620], startFitting: 'flange-wn', endFitting: 'flange-wn' },
    { branchId: 'HVAC-02', spoolTag: 'DU-02', spec: STANDARD_PIPE_SPECS['HVAC-DUCT-120'], start: [300, 460, 620], end: [300, 40, 620], startFitting: 'tee', endFitting: 'flange-wn' },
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
