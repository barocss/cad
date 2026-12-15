import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDxf, type DxfEntity } from '@barocss/cad';
import type { FlatPattern } from '@barocss/cad-sheet';
import { emptyDoc, type StudioDoc } from '../src/doc';
import { withNode } from '../src/doc/graph';
import { encodeStudioFile } from '../src/engine/container';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import {
  clipBendLineToFlatPattern,
  flatPatternToProjection,
  formatBendNote,
  resolveFlatPatternForDoc,
  rotateFlatPoint,
  unrotateFlatPoint,
} from '../src/drawing/flatPatternView';
import { readDrawingInputs } from '../src/drawing/inputs';
import { buildSheet } from '../src/drawing/sheet';
import { readDrawing, type DrawingSettings, type FlatPatternRotationDeg } from '../src/drawing/types';
import { layoutSheet } from '../src/drawing/views';
import { sheetDxf, sheetDxfDocument } from '../src/io/dxf';
import { pdfMissing, sheetPdf } from '../src/io/pdf';
import { sheetSvg } from '../src/io/svg';

function assertNear(actual: number, expected: number, tol: number, label: string): void {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label}: expected ${expected}, got ${actual} (diff ${Math.abs(actual - expected)} > ${tol})`,
  );
}

/**
 * 100 x 60 x 2 mm sheet-metal bracket with a 90° flange and a circular through-hole (Ø12 mm).
 */
function makeSheetBracketDoc(opts: {
  flangeLength?: number;
  bendRadius?: number;
  kFactor?: number;
  holeRadius?: number;
  secondFlangeDown?: boolean;
} = {}): StudioDoc {
  const flangeLength = opts.flangeLength ?? 30;
  const bendRadius = opts.bendRadius ?? 2;
  const kFactor = opts.kFactor ?? 0.4;
  const holeRadius = opts.holeRadius ?? 6;

  let doc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [100, 60],
  });
  doc = withNode(doc, {
    kind: 'sheet-base',
    sketch: 0,
    thickness: 2,
    bendRadius,
    kFactor,
  });
  // Add a 90° UP flange along the X=100 edge (side1|top)
  doc = withNode(doc, {
    kind: 'sheet-flange',
    parent: { node: 1, side: 'solid' },
    edges: ['n1.side1|n1.top'],
    length: flangeLength,
    angle: 90,
    bendRadius,
  });
  // Optional second DOWN flange on opposite X=0 edge (side3|bottom) to test UP + DOWN ISO 128 bend lines
  if (opts.secondFlangeDown) {
    doc = withNode(doc, {
      kind: 'sheet-flange',
      parent: { node: 2, side: 'solid' },
      edges: ['n1.side3|n1.top'],
      length: 25,
      angle: 90,
      bendRadius,
      flip: true,
    });
  }
  const holeTarget = opts.secondFlangeDown ? 3 : 2;
  // Circular through-hole on base plate at (40, 30) with radius 6 mm (Ø12 mm)
  doc = withNode(doc, {
    kind: 'hole',
    parent: { node: holeTarget, side: 'solid' },
    axis: 'z',
    side: 'max',
    center: [40, 30],
    radius: holeRadius,
    to: 'through',
  });
  return doc;
}

function buildDrawingBundle(doc: StudioDoc, settingsIn: Partial<DrawingSettings>) {
  const settings = readDrawing({
    sheet: 'A3',
    projection: 'third',
    hidden: true,
    dimensions: [],
    ...settingsIn,
  });
  const inputs = readDrawingInputs(doc, settings);
  assert.ok(typeof inputs !== 'string', typeof inputs === 'string' ? inputs : '');
  if (typeof inputs === 'string') throw new Error(inputs);
  const layout = layoutSheet(inputs.views, settings);
  const sheet = buildSheet(inputs.views, layout, settings, { ...inputs.meta, callout: inputs.callout, doc }, inputs.sections);
  const svg = sheetSvg(sheet, settings.title ?? 'sheet');
  const pdfBytes = sheetPdf(sheet, settings.title ?? 'sheet');
  const dxfDoc = sheetDxfDocument(sheet, layout, 'AC1015');
  const dxfRes = sheetDxf(sheet, layout, 'AC1015');
  return { settings, inputs, layout, sheet, svg, pdfBytes, dxfDoc, dxfRes };
}

test('#3859 AC1: 100x60x2 mm sheet + 90° flange + Ø12 hole Flat Pattern view matches sheet-flat <= 1e-6 mm with exact CIRCLE entity & Bend Table', () => {
  const doc = makeSheetBracketDoc({ flangeLength: 30, bendRadius: 2, kFactor: 0.4, holeRadius: 6 });
  const ev = evaluateDoc(doc, 0);
  assert.equal(ev.ok, true, ev.ok ? '' : ev.error);
  const flat = ev.bodies[0].flat!;
  assert.ok(flat, 'sheet bracket must produce a valid FlatPattern');

  const expectedW = flat.box.max[0] - flat.box.min[0];
  const expectedH = flat.box.max[1] - flat.box.min[1];
  assertNear(expectedH, 60, 1e-6, 'flat height matches 60 mm');
  assert.ok(expectedW > 100, `flat unfolded width (${expectedW}) must exceed 100 mm base`);

  const { sheet, svg, pdfBytes, dxfDoc, dxfRes } = buildDrawingBundle(doc, {
    title: 'Bracket Flat Pattern',
    flatPatterns: [
      {
        id: 'FP1',
        scale: 0.5,
        includeBendTable: true,
      },
    ],
  });

  // 1. Flat pattern placed alongside standard orthographic views on the same sheet
  assert.equal(sheet.flatPatterns?.length, 1);
  assert.equal(sheet.flatPatternsMissing, undefined);
  const fp = sheet.flatPatterns![0];
  assert.equal(fp.id, 'FP1');
  assert.equal(fp.scale, 0.5);
  assertNear(fp.widthMM, expectedW, 1e-6, 'flat pattern view width matches sheet-flat within 1e-6 mm');
  assertNear(fp.heightMM, expectedH, 1e-6, 'flat pattern view height matches sheet-flat within 1e-6 mm');

  // 2. Circular hole is projected as an exact full-circle analytic arc (ZERO polyline approximation)
  const holeEdge = fp.projection.edges.find(e => e.name.startsWith('flat.hole.'));
  assert.ok(holeEdge, 'flat pattern projection must contain circular hole edge');
  assert.ok(holeEdge.circle, 'circular hole edge must carry analytic circle metadata');
  assertNear(holeEdge.circle.radius, 6, 1e-6, 'hole circle radius must be exact 6 mm');
  assert.equal(holeEdge.pieces.length, 1);
  assert.equal(holeEdge.pieces[0].curve.kind, 'arc', 'circular hole must NOT be approximated as polyline');
  if (holeEdge.pieces[0].curve.kind === 'arc') {
    assertNear(holeEdge.pieces[0].curve.t1 - holeEdge.pieces[0].curve.t0, 2 * Math.PI, 1e-6, 'hole arc must be a full 2π circle');
  }

  // 3. DXF emits a true native CIRCLE entity for the circular hole (radius = 6 * scale = 3 mm on sheet)
  const dxfCircles = dxfDoc.entities.filter(
    (e): e is Extract<DxfEntity, { type: 'circle' }> => e.type === 'circle' && e.layer === 'VISIBLE',
  );
  assert.ok(
    dxfCircles.some(c => Math.abs(c.radius - 6 * fp.scale) < 1e-5),
    `DXF must emit an exact native CIRCLE entity of scaled radius ${6 * fp.scale} mm (got ${JSON.stringify(dxfCircles)})`,
  );
  const parsedDxf = parseDxf(dxfRes.text);
  assert.equal(parsedDxf.warnings.length, 0, `DXF must parse with 0 warnings: ${JSON.stringify(parsedDxf.warnings)}`);

  // 4. SVG contains flat-pattern group, bend line, bend note & exact arc path (no polyline for the hole)
  assert.ok(svg.includes('data-view="flat_pattern:FP1"'), 'SVG must include flat_pattern:FP1 view group');
  assert.ok(svg.includes('UP 90° R2.0'), 'SVG must include UP 90° R2.0 bend note');
  assert.ok(svg.includes('BEND TABLE'), 'SVG must include auto-synchronized Bend Table');
  assert.ok(svg.includes('FLAT PATTERN'), 'SVG must include FLAT PATTERN view label');

  // 5. PDF exports cleanly with zero missing WinAnsi characters
  assert.equal(pdfMissing(sheet).length, 0, `PDF must have 0 missing characters: ${JSON.stringify(pdfMissing(sheet))}`);
  const pdfText = new TextDecoder('latin1').decode(pdfBytes);
  assert.ok(pdfText.startsWith('%PDF-1.'), 'valid PDF header');
  assert.ok(pdfText.includes('BEND TABLE'), 'PDF contains synchronized Bend Table');
});

test('#3859 AC2: ISO 128 UP (Type 04 chain) vs DOWN (Type 05 double-dot) bend lines, exact boundary/cutout clipping & bend notes', () => {
  // Part with BOTH an UP bend and a DOWN bend
  const zDoc = makeSheetBracketDoc({ flangeLength: 30, bendRadius: 2, kFactor: 0.4, secondFlangeDown: true });
  const { sheet, svg, dxfDoc, dxfRes } = buildDrawingBundle(zDoc, {
    flatPatterns: [{ id: 'Z1', scale: 0.5 }],
  });

  assert.equal(sheet.flatPatterns?.length, 1);
  const fp = sheet.flatPatterns![0];
  assert.equal(fp.bendLines.length, 2, 'Z-bracket must produce 2 bend lines');
  const upBend = fp.bendLines.find(b => b.direction === 'up');
  const downBend = fp.bendLines.find(b => b.direction === 'down');
  assert.ok(upBend, 'must have UP bend line');
  assert.ok(downBend, 'must have DOWN bend line');
  assert.equal(upBend.isoLineType, '04');
  assert.equal(upBend.pen, 'center');
  assert.equal(upBend.noteText, 'UP 90° R2.0');
  assert.equal(downBend.isoLineType, '05');
  assert.equal(downBend.pen, 'phantom');
  assert.equal(downBend.noteText, 'DOWN 90° R2.0');

  // SVG distinguishes UP (Type 04 dash 8 1.5 1.5 1.5) and DOWN (Type 05 dash 10 1.5 1.5 1.5 1.5 1.5)
  assert.ok(svg.includes('data-bend-direction="up"'), 'SVG tags UP bend group');
  assert.ok(svg.includes('data-bend-direction="down"'), 'SVG tags DOWN bend group');
  assert.ok(svg.includes('stroke-dasharray="8 1.5 1.5 1.5"'), 'SVG renders ISO 128 Type 04 UP bend dash');
  assert.ok(svg.includes('stroke-dasharray="10 1.5 1.5 1.5 1.5 1.5"'), 'SVG renders ISO 128 Type 05 DOWN bend dash');
  assert.ok(svg.includes('UP 90° R2.0'));
  assert.ok(svg.includes('DOWN 90° R2.0'));

  // DXF routes UP bend to CENTER (BC_CENTER) and DOWN bend to PHANTOM (BC_PHANTOM)
  assert.ok(dxfDoc.entities.some(e => e.type === 'line' && e.layer === 'CENTER'), 'DXF routes UP bend line to CENTER');
  assert.ok(dxfDoc.entities.some(e => e.type === 'line' && e.layer === 'PHANTOM'), 'DXF routes DOWN bend line to PHANTOM');
  assert.ok(dxfDoc.linetypes.some(lt => lt.name === 'BC_CENTER'));
  assert.ok(dxfDoc.linetypes.some(lt => lt.name === 'BC_PHANTOM'));
  assert.equal(parseDxf(dxfRes.text).warnings.length, 0);

  // Direct analytic clipping check: bend line overshooting outer box and crossing a circular hole
  const syntheticFlat: FlatPattern = {
    thickness: 2,
    kFactor: 0.4,
    fixedFace: 'top',
    area: 100 * 60 - Math.PI * 100,
    box: { min: [0, 0], max: [100, 60] },
    loops: [
      {
        outer: true,
        area: 6000,
        segments: [
          { kind: 'line', a: [0, 0], b: [100, 0] },
          { kind: 'line', a: [100, 0], b: [100, 60] },
          { kind: 'line', a: [100, 60], b: [0, 60] },
          { kind: 'line', a: [0, 60], b: [0, 0] },
        ],
      },
      {
        outer: false,
        area: -Math.PI * 100,
        segments: [
          { kind: 'arc', center: [50, 30], radius: 10, start: [60, 30], end: [40, 30], ccw: false },
          { kind: 'arc', center: [50, 30], radius: 10, start: [40, 30], end: [60, 30], ccw: false },
        ],
      },
    ],
    bends: [],
  };
  const clipped = clipBendLineToFlatPattern([50, -15], [50, 75], syntheticFlat);
  assert.equal(clipped.length, 2, `overshoot bend crossing Ø20 hole must clip into 2 segments: ${JSON.stringify(clipped)}`);
  assertNear(clipped[0][0][1], 0, 1e-6, 'lower segment starts strictly on y=0 outer boundary');
  assertNear(clipped[0][1][1], 20, 1e-6, 'lower segment stops strictly on y=20 hole boundary');
  assertNear(clipped[1][0][1], 40, 1e-6, 'upper segment resumes strictly on y=40 hole boundary');
  assertNear(clipped[1][1][1], 60, 1e-6, 'upper segment ends strictly on y=60 outer boundary');
  assert.equal(formatBendNote({ direction: 'down', angle: 45.5, radius: 1.75 }), 'DOWN 45.5° R1.75');
});

test('#3859 AC3: Parametric flange height, bend radius & K-factor edits auto-sync flat dimensions, bend lines, notes, Bend Table & SVG/PDF/DXF', () => {
  const docBefore = makeSheetBracketDoc({ flangeLength: 30, bendRadius: 2, kFactor: 0.35 });
  const docAfter = makeSheetBracketDoc({ flangeLength: 45, bendRadius: 3, kFactor: 0.5 });

  const evBefore = evaluateDoc(docBefore, 0);
  const evAfter = evaluateDoc(docAfter, 0);
  assert.ok(evBefore.ok && evAfter.ok);
  const flatBefore = evBefore.bodies[0].flat!;
  const flatAfter = evAfter.bodies[0].flat!;

  const bBefore = buildDrawingBundle(docBefore, {
    flatPatterns: [{ id: 'FP_SYNC', scale: 0.5, includeBendTable: true }],
  });
  const bAfter = buildDrawingBundle(docAfter, {
    flatPatterns: [{ id: 'FP_SYNC', scale: 0.5, includeBendTable: true }],
  });

  const fpBefore = bBefore.sheet.flatPatterns![0];
  const fpAfter = bAfter.sheet.flatPatterns![0];

  assertNear(fpBefore.widthMM, flatBefore.box.max[0] - flatBefore.box.min[0], 1e-6, 'before width matches sheet-flat');
  assertNear(fpAfter.widthMM, flatAfter.box.max[0] - flatAfter.box.min[0], 1e-6, 'after width matches sheet-flat');
  assert.ok(fpAfter.widthMM > fpBefore.widthMM + 10, 'longer flange + higher K-factor increases flat unfolded width');

  // Bend line position & allowance shift cleanly with K-factor / radius update
  assert.equal(fpBefore.bendLines[0].noteText, 'UP 90° R2.0');
  assert.equal(fpAfter.bendLines[0].noteText, 'UP 90° R3.0');
  assert.ok(fpAfter.bendLines[0].allowanceMM > fpBefore.bendLines[0].allowanceMM + 1.5);

  // SVG, PDF, and DXF all reflect the updated bend note R3.0 and zero stale R2.0
  assert.ok(bAfter.svg.includes('UP 90° R3.0') && !bAfter.svg.includes('UP 90° R2.0'));
  const pdfAfterText = new TextDecoder('latin1').decode(bAfter.pdfBytes);
  assert.ok(pdfAfterText.includes('R3.0') && !pdfAfterText.includes('R2.0'));
  assert.ok(bAfter.dxfDoc.entities.some(e => e.type === 'text' && e.text === 'UP 90° R3.0'));
  assert.equal(bAfter.dxfDoc.entities.some(e => e.type === 'text' && e.text === 'UP 90° R2.0'), false);
});

test('#3859 AC4: 0°/90°/180°/270° discrete rotations preserve exact coordinate mapping, extents & attached flat_pattern dimensions', () => {
  const doc = makeSheetBracketDoc({ flangeLength: 30, bendRadius: 2, kFactor: 0.4, holeRadius: 6 });
  const ev = evaluateDoc(doc, 0);
  assert.ok(ev.ok);
  const flat = ev.bodies[0].flat!;
  const origW = flat.box.max[0] - flat.box.min[0];
  const origH = flat.box.max[1] - flat.box.min[1];

  const rotations: readonly FlatPatternRotationDeg[] = [0, 90, 180, 270];
  for (const rot of rotations) {
    // Round-trip coordinate bijection check
    const samplePt: [number, number] = [flat.box.min[0] + 40, flat.box.min[1] + 30];
    const mapped = rotateFlatPoint(samplePt, flat.box, rot);
    const inv = unrotateFlatPoint(mapped, flat.box, rot);
    assertNear(inv[0], samplePt[0], 1e-12, `rot ${rot}° inverse X`);
    assertNear(inv[1], samplePt[1], 1e-12, `rot ${rot}° inverse Y`);

    const projRes = flatPatternToProjection(flat, { id: 'FP_ROT', rotationDeg: rot });
    const wantW = rot === 90 || rot === 270 ? origH : origW;
    const wantH = rot === 90 || rot === 270 ? origW : origH;
    assertNear(projRes.widthMM, wantW, 1e-6, `rot ${rot}° widthMM`);
    assertNear(projRes.heightMM, wantH, 1e-6, `rot ${rot}° heightMM`);

    // Attach a diameter dimension directly to the hole in flat_pattern:FP_ROT!
    const holeEdge = projRes.projection.edges.find(e => e.name.startsWith('flat.hole.'))!;
    assert.ok(holeEdge && holeEdge.circle);
    const { sheet, dxfDoc } = buildDrawingBundle(doc, {
      flatPatterns: [{ id: 'FP_ROT', scale: 0.5, rotationDeg: rot, at: [320, 110] }],
      dimensions: [
        {
          id: `d_hole_${rot}`,
          view: 'flat_pattern:FP_ROT',
          kind: 'diameter',
          edge: holeEdge.name,
          near: [holeEdge.circle.center[0], holeEdge.circle.center[1], 0],
          place: [holeEdge.circle.center[0] + 15, holeEdge.circle.center[1] + 15],
        },
      ],
    });

    const dimRes = sheet.dimensions.find(d => d.dim.id === `d_hole_${rot}`);
    assert.ok(dimRes && dimRes.ok, `diameter dim on rotated (${rot}°) flat_pattern must resolve cleanly`);
    if (dimRes && dimRes.ok) {
      assertNear(dimRes.value, 12, 1e-6, `rot ${rot}° hole diameter must remain exactly Ø12 mm`);
    }
    assert.ok(
      dxfDoc.entities.some(e => e.type === 'dimension' && Math.abs(e.measurement - 12) < 1e-5),
      `DXF must emit native DIMENSION entity (12 mm) on ${rot}° rotated flat pattern`,
    );
  }
});

test('#3859 AC5: Non-sheet body returns structured refusal without crashing; readDrawing & Safe Save harden & round-trip flatPatterns', () => {
  // Plain solid extruded box (not sheet metal)
  let solidDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 40] });
  solidDoc = withNode(solidDoc, { kind: 'extrude', sketch: 0, height: 20 });

  const directRefusal = resolveFlatPatternForDoc(solidDoc, { id: 'FP_SOLID' });
  assert.equal(directRefusal.ok, false);
  if (!directRefusal.ok) {
    assert.equal(directRefusal.code, 'NOT_A_SHEET');
    assert.ok(directRefusal.message.includes('[NOT_A_SHEET]'));
  }

  const missingBodyRefusal = resolveFlatPatternForDoc(solidDoc, { id: 'FP_GHOST', bodyKey: 'b999' });
  assert.equal(missingBodyRefusal.ok, false);
  if (!missingBodyRefusal.ok) {
    assert.equal(missingBodyRefusal.code, 'BODY_NOT_FOUND');
  }

  // Drawing build with non-sheet body records flatPatternsMissing cleanly without throwing
  const { sheet } = buildDrawingBundle(solidDoc, {
    flatPatterns: [{ id: 'FP_SOLID' }],
  });
  assert.equal(sheet.flatPatterns, undefined);
  assert.equal(sheet.flatPatternsMissing?.length, 1);
  assert.equal(sheet.flatPatternsMissing![0].why, 'not-a-sheet');
  assert.equal(sheet.flatPatternsMissing![0].code, 'NOT_A_SHEET');

  // readDrawing rejects prototype keys, invalid rotationDeg, non-positive/NaN scales
  const sanitized = readDrawing({
    sheet: 'A3',
    projection: 'third',
    hidden: true,
    dimensions: [],
    flatPatterns: [
      { id: '__proto__', rotationDeg: 0 },
      { id: 'BAD_ROT', rotationDeg: 45 },
      { id: 'BAD_SCALE', scale: -1 },
      { id: 'BAD_NAN', scale: Number.NaN },
      { id: 'GOOD_FP', rotationDeg: 90, scale: 0.5, includeBendTable: true },
    ] as unknown as DrawingSettings['flatPatterns'],
  });
  assert.equal(sanitized.flatPatterns?.length, 1);
  assert.equal(sanitized.flatPatterns![0].id, 'GOOD_FP');
  assert.equal(sanitized.flatPatterns![0].rotationDeg, 90);

  // Safe Save -> readStudioDoc round-trip preserves drawing.flatPatterns losslessly
  const sheetDoc: StudioDoc = {
    ...makeSheetBracketDoc(),
    drawing: sanitized,
  };
  const saved = encodeStudioFile(sheetDoc);
  const loaded = readStudioDoc(new TextDecoder().decode(saved));
  assert.ok('doc' in loaded);
  assert.equal(loaded.doc.drawing?.flatPatterns?.length, 1);
  assert.equal(loaded.doc.drawing?.flatPatterns?.[0].id, 'GOOD_FP');
  assert.equal(loaded.doc.drawing?.flatPatterns?.[0].rotationDeg, 90);
});

test('#4078 review regressions: arc t0=pi horizontal ray parity, mixed-winding arc rejection & fixedFace Bend Table sync', () => {
  // 1. Arc start-vertex horizontal ray parity (t0 = pi, sin(pi) = 0, cos(pi) = -1):
  // Left vertical line descends from (0, 20) to (0, 10) meeting CCW lower semicircle center=(10, 10), r=10 starting at t0=pi -> (20, 10),
  // right vertical line ascends (20, 10) -> (20, 20), top line (20, 20) -> (0, 20).
  // A horizontal bend line at y = 10 passes right through the t0=pi arc start vertex and must remain inside [0, 20].
  const capsuleFlat: FlatPattern = {
    fixedFace: 'base',
    thickness: 2,
    bends: [],
    box: { min: [0, 0], max: [20, 20] },
    loops: [
      {
        outer: true,
        segments: [
          { kind: 'line', a: [0, 20], b: [0, 10] },
          { kind: 'arc', center: [10, 10], radius: 10, start: [0, 10], end: [20, 10], ccw: true },
          { kind: 'line', a: [20, 10], b: [20, 20] },
          { kind: 'line', a: [20, 20], b: [0, 20] },
        ],
      },
    ],
  };
  const clippedAtArcStartY = clipBendLineToFlatPattern([-5, 10], [25, 10], capsuleFlat);
  assert.equal(clippedAtArcStartY.length, 1, 'horizontal bend line at y=cy (t0=pi) must stay inside the rounded outline');
  assertNear(clippedAtArcStartY[0][0][0], 0, 1e-4, 'clipped start X at left tangent vertex');
  assertNear(clippedAtArcStartY[0][1][0], 20, 1e-4, 'clipped end X at right tangent vertex');

  // 2. Mixed-winding opposing semicircles (ccw: true 0->pi then ccw: false pi->0) must NOT consolidate into a full 2pi circle
  const opposingArcsFlat: FlatPattern = {
    fixedFace: 'base',
    thickness: 2,
    bends: [],
    box: { min: [0, 0], max: [40, 40] },
    loops: [
      {
        outer: true,
        segments: [
          { kind: 'line', a: [0, 0], b: [40, 0] },
          { kind: 'line', a: [40, 0], b: [40, 40] },
          { kind: 'line', a: [40, 40], b: [0, 40] },
          { kind: 'line', a: [0, 40], b: [0, 0] },
        ],
      },
      {
        outer: false,
        segments: [
          { kind: 'arc', center: [20, 20], radius: 6, start: [26, 20], end: [14, 20], ccw: true },
          { kind: 'arc', center: [20, 20], radius: 6, start: [14, 20], end: [26, 20], ccw: false },
        ],
      },
    ],
  };
  const opposingProj = flatPatternToProjection(opposingArcsFlat, { id: 'FP_MIX' });
  const holeEdges = opposingProj.projection.edges.filter(e => e.name.startsWith('flat.hole.'));
  assert.equal(holeEdges.length, 2, 'opposing-winding semicircles must remain 2 separate arc edges, never merged into 1 full circle');
  assert.ok(holeEdges.every(e => e.circle && !e.circle.full), 'neither opposing semicircle may be marked full: true');

  // 3. fixedFace override on Flat Pattern synchronizes auto-generated flat_bends_table UP/DOWN directions
  const doc = makeSheetBracketDoc();
  const brep = partBreps(doc)[0].brep;
  const defaultResolved = resolveFlatPatternForDoc(doc, { id: 'FP_DEF' });
  assert.equal(defaultResolved.ok, true);
  if (!defaultResolved.ok) return;
  const defaultDir = defaultResolved.flat.bends[0].direction;

  // Find a planar face on the sheet body whose flat pattern flips bend direction relative to default fixedFace
  let flippedFace: string | null = null;
  for (const face of brep.faces) {
    const faceKey = face.name ?? face.id;
    if (!faceKey || faceKey === defaultResolved.flat.fixedFace) continue;
    const alt = resolveFlatPatternForDoc(doc, { id: 'FP_ALT', fixedFace: faceKey });
    if (alt.ok && alt.flat.bends.length > 0 && alt.flat.bends[0].direction !== defaultDir) {
      flippedFace = faceKey;
      break;
    }
  }
  assert.ok(flippedFace, 'sheet bracket must have an alternate fixedFace that flips bend direction');

  const { inputs, sheet, svg } = buildDrawingBundle(doc, {
    sheet: 'A2',
    projection: 'third',
    hidden: false,
    flatPatterns: [
      { id: 'FP_ALT', fixedFace: flippedFace!, includeBendTable: true, showBendNotes: true },
    ],
  });

  const fpPlaced = sheet.flatPatterns?.find(f => f.id === 'FP_ALT');
  assert.ok(fpPlaced && fpPlaced.bendLines.length > 0);
  const expectedDirs = fpPlaced!.bendLines.map(bl => (bl.direction === 'up' ? 'UP' : 'DOWN'));
  assert.notEqual(expectedDirs[0], defaultDir === 'up' ? 'UP' : 'DOWN', 'fixedFace override must flip flat pattern bend direction');

  assert.ok(sheet.tables?.some(t => t.id === 'flat_bends_table'), 'auto-generated flat_bends_table must be placed on sheet');
  const bendTableContent = inputs.meta.tableContent!({ id: 'flat_bends_table', from: 'bends' });
  assert.ok(!('error' in bendTableContent), 'flat_bends_table content must resolve cleanly');
  if ('error' in bendTableContent) return;
  const dirColIdx = bendTableContent.columns.findIndex(c => c.key === 'dir' || /dir/i.test(c.label));
  assert.ok(dirColIdx >= 0, 'Bend Table must contain direction column');
  const tableDirs = bendTableContent.rows.map(row => String(row[dirColIdx]));
  assert.deepEqual(tableDirs, expectedDirs, 'flat_bends_table UP/DOWN directions must match fixedFace-overridden flat pattern bend notes');
  const bendTableGroup = sheet.groups.find(g => g.role === 'table' && g.id === 'flat_bends_table');
  assert.ok(bendTableGroup, 'flat_bends_table mark group must be emitted');
  const tableTexts = bendTableGroup!.marks.filter(m => m.kind === 'text').map(m => m.text);
  assert.ok(tableTexts.includes(expectedDirs[0]), `rendered Bend Table must contain flipped direction "${expectedDirs[0]}"`);
  assert.ok(svg.includes(fpPlaced!.bendLines[0].noteText), `SVG must include flipped bend note "${fpPlaced!.bendLines[0].noteText}"`);
});

test('#4086 regression: resolveFlatPatternForDoc fixedFace override preserves bendTable per-bend K-factors, provenance & synchronized Bend Table', () => {
  // Two-flange bracket with distinct bend radii (R=2 -> K=0.28, R=5 -> K=0.46) governed by a BendTable
  const bendTable = {
    id: 'shop_4086',
    sources: [{ id: 'shop_rows', label: 'Shop bend table' }],
    rows: [
      { thickness: 2, radius: 2, angle: 90, kFactor: 0.28, source: 'shop_rows' },
      { thickness: 2, radius: 5, angle: 90, kFactor: 0.46, source: 'shop_rows' },
    ],
  };
  let doc: StudioDoc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [100, 60],
  });
  doc = withNode(doc, {
    kind: 'sheet-base',
    sketch: 0,
    thickness: 2,
    bendRadius: 2,
    bendTable,
  });
  doc = withNode(doc, {
    kind: 'sheet-flange',
    parent: { node: 1, side: 'solid' },
    edges: ['n1.side1|n1.top'],
    length: 30,
    angle: 90,
    bendRadius: 2,
  });
  doc = withNode(doc, {
    kind: 'sheet-flange',
    parent: { node: 2, side: 'solid' },
    edges: ['n1.side3|n1.top'],
    length: 30,
    angle: 90,
    bendRadius: 5,
    flip: true,
  });

  const defRes = resolveFlatPatternForDoc(doc, { id: 'FP_DEF' });
  assert.equal(defRes.ok, true, defRes.ok ? '' : defRes.message);
  if (!defRes.ok) return;
  assert.equal(defRes.flat.bends.length, 2, 'bracket must have 2 distinct bends');
  const defKs = defRes.flat.bends.map(b => b.kFactor).sort((a, b) => a - b);
  assertNear(defKs[0], 0.28, 1e-6, 'default unfold R=2 bend K-factor from bendTable');
  assertNear(defKs[1], 0.46, 1e-6, 'default unfold R=5 bend K-factor from bendTable');
  const defSpanX = defRes.flat.box.max[0] - defRes.flat.box.min[0];
  const defSpanY = defRes.flat.box.max[1] - defRes.flat.box.min[1];

  // Pick a different fixedFace on the same sheet body
  const brep = partBreps(doc)[0].brep;
  let altFace: string | null = null;
  for (const face of brep.faces) {
    const key = face.name ?? face.id;
    if (!key || key === defRes.flat.fixedFace) continue;
    const probe = resolveFlatPatternForDoc(doc, { id: 'FP_PROBE', fixedFace: key });
    if (probe.ok && probe.flat.bends.length === 2) {
      altFace = key;
      break;
    }
  }
  assert.ok(altFace, 'sheet bracket must admit an alternate fixedFace');

  const altRes = resolveFlatPatternForDoc(doc, { id: 'FP_ALT_TABLE', fixedFace: altFace! });
  assert.equal(altRes.ok, true, altRes.ok ? '' : altRes.message);
  if (!altRes.ok) return;

  // Both bends must retain their distinct bendTable K-factors and table provenance (never collapsed to single scalar!)
  const altKs = altRes.flat.bends.map(b => b.kFactor).sort((a, b) => a - b);
  assertNear(altKs[0], 0.28, 1e-6, 'fixedFace override must preserve R=2 bendTable K=0.28');
  assertNear(altKs[1], 0.46, 1e-6, 'fixedFace override must preserve R=5 bendTable K=0.46');
  assert.ok(altRes.flat.bends.every(b => b.table?.table === 'shop_4086'), 'all bends must retain shop_4086 table provenance');

  // Developed bounding dimensions must remain invariant regardless of which planar face is fixed
  const altSpanX = altRes.flat.box.max[0] - altRes.flat.box.min[0];
  const altSpanY = altRes.flat.box.max[1] - altRes.flat.box.min[1];
  const defSorted = [defSpanX, defSpanY].sort((a, b) => a - b);
  const altSorted = [altSpanX, altSpanY].sort((a, b) => a - b);
  assertNear(altSorted[0], defSorted[0], 1e-4, 'developed short span preserved across fixedFace override');
  assertNear(altSorted[1], defSorted[1], 1e-4, 'developed long span preserved across fixedFace override');

  // Synchronized Bend Table on the drawing sheet must also report both distinct K-factors (0.28 and 0.46)
  const { inputs } = buildDrawingBundle(doc, {
    sheet: 'A2',
    projection: 'third',
    hidden: false,
    flatPatterns: [{ id: 'FP_ALT_TABLE', fixedFace: altFace!, includeBendTable: true }],
  });
  const table = inputs.meta.tableContent!({ id: 'flat_bends_table', from: 'bends' });
  assert.ok(!('error' in table), 'flat_bends_table must resolve cleanly');
  if ('error' in table) return;
  const kCol = table.columns.findIndex(c => c.key === 'k' || /k/i.test(c.label));
  assert.ok(kCol >= 0, 'Bend Table must contain K-factor column');
  const tableKs = table.rows.map(r => Number(r[kCol])).sort((a, b) => a - b);
  assertNear(tableKs[0], 0.28, 1e-6, 'Bend Table must show K=0.28 for R=2 bend');
  assertNear(tableKs[1], 0.46, 1e-6, 'Bend Table must show K=0.46 for R=5 bend');
});
