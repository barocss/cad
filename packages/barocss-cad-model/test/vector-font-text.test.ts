import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep } from '@barocss/cad';
import {
  BUILTIN_VECTOR_FONT_ID,
  BUILTIN_VECTOR_FONTS,
  buildVectorFontProfiles,
  buildVectorTextStrokes,
  builtinFontSource,
  extractTextEngravingPaths,
  getBuiltinVectorGlyph,
  param,
  part,
  planFollowLineEngraving,
  type BodyQuery,
} from '../src/api';
import { camPackage } from '../src/mfg';
import { textEditCommand } from '../src/app/textCommand';
import { explodeTextNodeInDoc } from '../src/app/explodeTextCommand';
import { dropBlobs, fontRefs } from '../src/engine/blobs';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { emptyDoc, type StudioDoc } from '../src/doc/types';

const topFace = (body: BodyQuery) => body.faces().facing('+z');

test('built-in MIT vector font catalog covers full printable ASCII and engineering symbols', () => {
  assert.ok(BUILTIN_VECTOR_FONTS.length >= 1);
  const info = BUILTIN_VECTOR_FONTS[0];
  assert.equal(info.id, BUILTIN_VECTOR_FONT_ID);
  assert.equal(info.license, 'MIT');
  assert.ok(info.glyphCount >= 100);

  // Printable ASCII (0x20..0x7E) + engineering symbols
  const engineeringSymbols = ['°', '±', 'Ø', 'ø', '×', 'µ', '·', '–', '—', '²', '³', '÷'];
  const chars: string[] = [];
  for (let cp = 0x20; cp <= 0x7e; cp++) chars.push(String.fromCodePoint(cp));
  chars.push(...engineeringSymbols);

  for (const ch of chars) {
    const cp = ch.codePointAt(0)!;
    const glyph = getBuiltinVectorGlyph(cp);
    assert.ok(glyph.glyphId > 0, `expected dedicated glyphId for ${JSON.stringify(ch)}`);
    assert.ok(glyph.advance > 0, `expected positive advance for ${JSON.stringify(ch)}`);
    if (ch === ' ') continue;

    const strokeRun = buildVectorTextStrokes(ch, { size: 10, style: 'single-line' });
    assert.ok(strokeRun.strokes.length >= 1, `expected >= 1 centerline stroke for ${JSON.stringify(ch)}`);
    assert.ok(strokeRun.totalStrokeLengthMM > 0, `expected positive stroke length for ${JSON.stringify(ch)}`);

    const profileRun = buildVectorFontProfiles(ch, { size: 10 });
    assert.equal(profileRun.glyphs.length, 1);
    assert.ok(
      profileRun.glyphs[0].components.length >= 1,
      `expected >= 1 valid closed outline component for ${JSON.stringify(ch)}`,
    );
    for (const comp of profileRun.glyphs[0].components) {
      assert.ok(comp.outer.length >= 3, `expected valid outer loop for ${JSON.stringify(ch)}`);
    }
  }

  // Closed-counter glyphs must preserve inner holes when stroked into outline profiles
  for (const ch of ['O', '0', '8', 'A', 'Ø']) {
    const run = buildVectorFontProfiles(ch, { size: 12 });
    const holeCount = run.glyphs[0].components.reduce((acc, c) => acc + c.holes.length, 0);
    assert.ok(holeCount >= 1, `expected inner hole(s) for closed-counter glyph ${JSON.stringify(ch)}, got ${holeCount}`);
  }
});

test('zero-TTF built-in vector font creates strict manifold solid text and round-trips through .bcad with zero blobs', async () => {
  const made = part('serial-tag')
    .parameter('TextSize', 10)
    .parameter('TextHeight', 2)
    .parameter('StrokeW', 1.0)
    .text('SN-08A', {
      size: param('TextSize'),
      h: param('TextHeight'),
      strokeWidth: param('StrokeW'),
    });

  assert.equal(fontRefs(made.doc).size, 0, 'built-in vector font must require zero TTF blobs');
  const eval1 = evaluateDoc(made.doc, 1);
  assert.ok(eval1.ok, eval1.ok ? '' : eval1.error.detail);
  assert.equal(eval1.bodies.length, 1);

  const breps = partBreps(made.doc);
  assert.equal(breps.length, 1);
  const strictCheck = checkBrep(breps[0].brep, { strict: true });
  assert.equal(strictCheck.valid, true, strictCheck.issues.join('\n'));

  const vol1 = made.mass({ density: 1 }).volume;
  assert.ok(vol1 > 5, `expected positive solid text volume, got ${vol1}`);

  // Parametric edits: taller height and wider strokeWidth must increase solid volume cleanly
  const tallerVol = made.withParameters({ TextHeight: 4 }).mass({ density: 1 }).volume;
  assert.ok(Math.abs(tallerVol - vol1 * 2) < 1e-4, `expected 2x volume on 2x height: ${tallerVol} vs ${vol1 * 2}`);

  const thickerVol = made.withParameters({ StrokeW: 1.5 }).mass({ density: 1 }).volume;
  assert.ok(thickerVol > vol1 * 1.15, `expected thicker strokeWidth to increase volume: ${thickerVol} vs ${vol1}`);

  // .bcad save/reload round-trip with empty blob store
  const encoded = encodeStudioFile(made.doc);
  dropBlobs([]);
  const reopened = await readStudioFile(encoded);
  assert.ok('doc' in reopened, JSON.stringify(reopened));
  assert.deepEqual(reopened.doc, made.doc);

  const restoredPart = part('reopened', reopened.doc);
  assert.ok(Math.abs(restoredPart.mass({ density: 1 }).volume - vol1) < 1e-6);

  // Also verify raw StudioDoc TextNode with omitted `font` defaults to built-in vector font
  const omittedFontDoc: StudioDoc = {
    ...emptyDoc(),
    nodes: [{ kind: 'text', id: 't0', text: 'Ø10±0.1', size: 12, height: 1.5 }],
  };
  const omittedEval = evaluateDoc(omittedFontDoc, 1);
  assert.ok(omittedEval.ok, omittedEval.ok ? '' : omittedEval.error.detail);
  const omittedBreps = partBreps(omittedFontDoc);
  assert.equal(omittedBreps.length, 1);
  assert.equal(checkBrep(omittedBreps[0].brep, { strict: true }).valid, true);
});

test('single-line and skeleton styles emit centerline strokes with zero double-wall extrusion and feed CAM follow-line engraving', async () => {
  for (const style of ['single-line', 'skeleton'] as const) {
    const plate = part(`engrave-${style}`)
      .parameter('EngraveSize', 8)
      .parameter('EngraveDepth', 0.4)
      .box({ w: 80, d: 30, h: 10 })
      .text('REV-A Ø8', {
        size: param('EngraveSize'),
        h: param('EngraveDepth'),
        style,
        plane: { origin: [6, 10, 10], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      });

    // Zero double-wall solid extrusion: only the 80x30x10 plate solid exists
    assert.equal(plate.bodies().length, 1);
    assert.ok(Math.abs(plate.mass({ density: 1 }).volume - 80 * 30 * 10) < 1e-6);
    assert.equal(fontRefs(plate.doc).size, 0);

    // Extract 3D centerline engraving paths directly from the StudioDoc
    const paths = extractTextEngravingPaths(plate.doc);
    assert.equal(paths.length, 1);
    assert.equal(paths[0].style, style);
    assert.equal(paths[0].depth, 0.4);
    assert.ok(paths[0].strokes.length >= 6);
    assert.ok(paths[0].totalStrokeLengthMM > 10);

    // Every centerline stroke lies cleanly on the z = 10 top plane
    for (const stroke of paths[0].strokes) {
      assert.ok(stroke.points.length >= 2);
      for (const pt of stroke.points) {
        assert.ok(Math.abs(pt[2] - 10) < 1e-9, `expected stroke point on z=10, got ${pt[2]}`);
      }
    }

    // Plan multi-pass follow-line CNC engraving moves (0.4 mm total depth in 0.2 mm stepdown = 2 levels)
    const plan = planFollowLineEngraving(paths, { stepdown: 0.2, safeClearanceMM: 5 });
    assert.equal(plan.passes.length, 2);
    assert.ok(Math.abs(plan.passes[0].level - 0.2) < 1e-9);
    assert.ok(Math.abs(plan.passes[1].level - 0.4) < 1e-9);
    assert.ok(Math.abs(plan.totalCutLengthMM - paths[0].totalStrokeLengthMM * 2) < 1e-6);

    const feedMoves = plan.moves.filter(m => m.kind === 'feed');
    assert.ok(feedMoves.length >= paths[0].strokes.length * 2);
    // Pass 1 feeds at z = 9.8, Pass 2 feeds at z = 9.6
    const level1Feeds = plan.moves.slice(plan.passes[0].from, plan.passes[0].to).filter(m => m.kind === 'feed');
    const level2Feeds = plan.moves.slice(plan.passes[1].from, plan.passes[1].to).filter(m => m.kind === 'feed');
    for (const m of level1Feeds) {
      assert.ok(Math.abs(m.a[2] - 9.8) < 1e-9 && Math.abs(m.b[2] - 9.8) < 1e-9);
    }
    for (const m of level2Feeds) {
      assert.ok(Math.abs(m.a[2] - 9.6) < 1e-9 && Math.abs(m.b[2] - 9.6) < 1e-9);
    }

    // Nearest-neighbor ordering reduces or matches unoptimized rapid travel
    const unoptimized = planFollowLineEngraving(paths, { stepdown: 0.4, optimizeOrder: false });
    const optimized = planFollowLineEngraving(paths, { stepdown: 0.4, optimizeOrder: true });
    assert.ok(
      optimized.totalRapidLengthMM <= unoptimized.totalRapidLengthMM + 1e-6,
      `expected optimized rapid ${optimized.totalRapidLengthMM} <= unoptimized ${unoptimized.totalRapidLengthMM}`,
    );

    // CAM Package integration: camPackage emits follow-line 'engrave' passes in the +z setup
    const evalRes = evaluateDoc(plate.doc, 1);
    assert.ok(evalRes.ok, evalRes.ok ? '' : evalRes.error.detail);
    const pkg = camPackage(plate.doc, evalRes.bodies, { toolDiameter: 1 });
    const zSetup = pkg.setups.find(s => s.setup === '+Z');
    assert.ok(zSetup, 'expected +Z setup in CAM package for top-plane engraving text');
    const engravePasses = zSetup.passes.filter(p => p.kind === 'engrave');
    assert.ok(engravePasses.length >= 1, 'expected at least one engrave pass in CAM package');
    assert.equal(engravePasses[0].feature, paths[0].feature);

    // Parametric update + .bcad save/reload round-trip
    const bigger = plate.withParameters({ EngraveSize: 12, EngraveDepth: 0.6 });
    const biggerPaths = extractTextEngravingPaths(bigger.doc);
    assert.ok(biggerPaths[0].totalStrokeLengthMM > paths[0].totalStrokeLengthMM * 1.4);
    assert.equal(biggerPaths[0].depth, 0.6);

    const encoded = encodeStudioFile(bigger.doc);
    const opened = await readStudioFile(encoded);
    assert.ok('doc' in opened, JSON.stringify(opened));
    assert.deepEqual(opened.doc, bigger.doc);
  }
});

test('built-in vector font supports zero-TTF textRelief emboss and engrave on a solid face', () => {
  const slabVolume = 50 * 30 * 10;
  for (const mode of ['emboss', 'engrave'] as const) {
    const made = part(`relief-${mode}`)
      .box({ w: 50, d: 30, h: 10 })
      .textRelief(topFace, 'OK', {
        size: 10,
        depth: 1.5,
        at: [8, 10],
        mode,
      });

    assert.equal(fontRefs(made.doc).size, 0);
    const breps = partBreps(made.doc);
    assert.equal(breps.length, 1);
    const checked = checkBrep(breps[0].brep, { strict: true });
    assert.equal(checked.valid, true, checked.issues.join('\n'));

    const vol = made.mass({ density: 1 }).volume;
    if (mode === 'emboss') {
      assert.ok(vol > slabVolume + 1, `expected embossed volume > ${slabVolume}, got ${vol}`);
    } else {
      assert.ok(vol < slabVolume - 1, `expected engraved volume < ${slabVolume}, got ${vol}`);
    }
  }
});

test('built-in vector font text supports in-place editing and explodeTextNodeInDoc', () => {
  const made = part('editable').text(builtinFontSource(), 'A1', { size: 10, h: 2 });
  const editCmd = textEditCommand(0, made.doc.nodes[0] as Extract<StudioDoc['nodes'][number], { kind: 'text' }>);
  const evalRes = evaluateDoc(made.doc, 1);
  assert.ok(evalRes.ok);

  const editedDoc = editCmd.build(
    { doc: made.doc, bodies: evalRes.bodies, selection: { bodies: [], faces: [], edges: [] } },
    { text: 'B2', size: 14, style: 'single-line', height: 0.5 },
  );
  const editedNode = editedDoc.nodes[0];
  assert.equal(editedNode.kind, 'text');
  assert.equal(editedNode.text, 'B2');
  assert.equal(editedNode.size, 14);
  assert.equal(editedNode.style, 'single-line');
  assert.equal(extractTextEngravingPaths(editedDoc).length, 1);

  // Explode built-in outline text into editable closed polygon sketch curves
  const explodedOutline = explodeTextNodeInDoc(made.doc, 0);
  assert.equal(explodedOutline.doc.nodes[0].kind, 'sketch');
  assert.ok(explodedOutline.explodedShapesCount >= 2);

  // Explode single-line text into editable centerline sketch polylines
  const explodedSingle = explodeTextNodeInDoc(editedDoc, 0);
  assert.equal(explodedSingle.doc.nodes[0].kind, 'sketch');
  assert.ok(explodedSingle.explodedShapesCount >= 2);
});

test('explodeTextNodeInDoc on closed single-line/skeleton strokes (O, 08, Ø) emits zero-length-free closed loops that evaluate & extrude cleanly', () => {
  for (const style of ['single-line', 'skeleton'] as const) {
    // Single closed loop glyph 'O' (16 segments)
    const docO: StudioDoc = {
      ...emptyDoc(),
      nodes: [{ kind: 'text', id: 'tO', text: 'O', size: 10, style }],
    };
    const resO = explodeTextNodeInDoc(docO, 0);
    const sketchO = resO.doc.nodes[0];
    assert.equal(sketchO.kind, 'sketch');
    assert.equal(sketchO.profile, 'loop');
    assert.equal(sketchO.end, undefined, 'closed exploded loop must omit open end field');
    assert.equal(sketchO.segments?.length, 16, `expected 16 non-degenerate segments for 'O', got ${sketchO.segments?.length}`);
    for (const seg of sketchO.segments ?? []) {
      assert.equal(seg.kind, 'line');
      const len = Math.hypot(seg.end[0] - seg.start[0], seg.end[1] - seg.start[1]);
      assert.ok(len > 1e-4, `expected strictly positive segment length, got ${len}`);
    }
    const evalO = evaluateDoc(resO.doc, 1);
    assert.ok(evalO.ok, evalO.ok ? '' : evalO.error.detail);

    // Extruding the exploded closed 'O' loop must produce a strict valid B-rep solid
    const extrudedDoc: StudioDoc = {
      ...resO.doc,
      nodes: [...resO.doc.nodes, { kind: 'extrude', id: 'eO', sketch: 0, height: 3 }],
    };
    const evalExt = evaluateDoc(extrudedDoc, 1);
    assert.ok(evalExt.ok, evalExt.ok ? '' : evalExt.error.detail);
    const breps = partBreps(extrudedDoc);
    assert.equal(breps.length, 1);
    const checked = checkBrep(breps[0].brep, { strict: true });
    assert.equal(checked.valid, true, checked.issues.join('\n'));

    // Multi-stroke closed glyphs '08' & 'Ø' -> verify zero duplicate closing vertices on construction polygons too
    const doc08: StudioDoc = {
      ...emptyDoc(),
      nodes: [{ kind: 'text', id: 't08', text: '08Ø', size: 10, style }],
    };
    const res08 = explodeTextNodeInDoc(doc08, 0);
    const sketch08 = res08.doc.nodes[0];
    assert.equal(sketch08.kind, 'sketch');
    assert.equal(sketch08.profile, 'loop');
    for (const seg of sketch08.segments ?? []) {
      if (seg.kind === 'line') {
        const len = Math.hypot(seg.end[0] - seg.start[0], seg.end[1] - seg.start[1]);
        assert.ok(len > 1e-4, `zero-length segment found in '08Ø' primary loop`);
      }
    }
    for (const c of sketch08.construction ?? []) {
      if (c.kind === 'polygon' && c.closed) {
        const first = c.points[0];
        const last = c.points[c.points.length - 1];
        assert.ok(
          Math.hypot(last[0] - first[0], last[1] - first[1]) > 1e-4,
          'closed construction polygon must not duplicate its closing start vertex',
        );
      }
    }
    const eval08 = evaluateDoc(res08.doc, 1);
    assert.ok(eval08.ok, eval08.ok ? '' : eval08.error.detail);
  }
});

test('extractTextEngravingPaths resolves live target face height for single-line/skeleton text-relief and skips unresolvable faces', () => {
  for (const style of ['single-line', 'skeleton'] as const) {
    const plate = part(`relief-engrave-${style}`)
      .parameter('PlateH', 10)
      .box({ w: 50, d: 30, h: param('PlateH') })
      .textRelief(topFace, 'OK', {
        size: 10,
        depth: 0.4,
        at: [8, 10],
        mode: 'engrave',
        style,
      });

    // At PlateH = 10 mm, extracted strokes lie on z = 10 and follow-line feeds cut at z = 9.6
    const paths10 = extractTextEngravingPaths(plate.doc);
    assert.equal(paths10.length, 1);
    assert.ok(paths10[0].strokes.length >= 2);
    assert.ok(Math.abs(paths10[0].plane.origin[2] - 10) < 1e-6);
    for (const stroke of paths10[0].strokes) {
      for (const pt of stroke.points) {
        assert.ok(Math.abs(pt[2] - 10) < 1e-6, `expected text-relief stroke on z=10, got ${pt[2]}`);
      }
    }
    const plan10 = planFollowLineEngraving(paths10, { stepdown: 0.4 });
    const feeds10 = plan10.moves.filter(m => m.kind === 'feed');
    assert.ok(feeds10.length > 0);
    for (const m of feeds10) {
      assert.ok(Math.abs(m.a[2] - 9.6) < 1e-6 && Math.abs(m.b[2] - 9.6) < 1e-6, `expected cut at z=9.6, got ${m.a[2]}..${m.b[2]}`);
    }

    // CAM package integration cuts at z = 9.6 (not z = -0.4 under the stock!)
    const eval10 = evaluateDoc(plate.doc, 1);
    assert.ok(eval10.ok, eval10.ok ? '' : eval10.error.detail);
    const pkg = camPackage(plate.doc, eval10.bodies, { toolDiameter: 1 });
    const zSetup = pkg.setups.find(s => s.setup === '+Z');
    assert.ok(zSetup);
    const engravePass = zSetup.passes.find(p => p.kind === 'engrave');
    assert.ok(engravePass);
    const camFeeds = zSetup.moves.slice(engravePass.from, engravePass.to).filter(m => m.kind === 'feed');
    assert.ok(camFeeds.length > 0);
    for (const m of camFeeds) {
      assert.ok(Math.abs(m.a[2] - 9.6) < 1e-6 && Math.abs(m.b[2] - 9.6) < 1e-6, `expected CAM feed at z=9.6, got ${m.a[2]}`);
    }

    // Parametric height change (PlateH: 10 -> 15 mm) updates live engraving plane to z = 15 (cut at z = 14.6)
    const taller = plate.withParameters({ PlateH: 15 });
    const paths15 = extractTextEngravingPaths(taller.doc);
    assert.equal(paths15.length, 1);
    for (const stroke of paths15[0].strokes) {
      for (const pt of stroke.points) {
        assert.ok(Math.abs(pt[2] - 15) < 1e-6, `expected updated text-relief stroke on z=15, got ${pt[2]}`);
      }
    }
    const plan15 = planFollowLineEngraving(paths15, { stepdown: 0.4 });
    for (const m of plan15.moves.filter(mv => mv.kind === 'feed')) {
      assert.ok(Math.abs(m.a[2] - 14.6) < 1e-6 && Math.abs(m.b[2] - 14.6) < 1e-6);
    }

    // Unresolvable face name MUST NOT silently fall back to z = 0
    const brokenReliefDoc: StudioDoc = structuredClone(plate.doc);
    const reliefNode = brokenReliefDoc.nodes[brokenReliefDoc.nodes.length - 1];
    assert.equal(reliefNode.kind, 'text-relief');
    reliefNode.faces = ['n1.nonexistent_face'];
    assert.deepEqual(extractTextEngravingPaths(brokenReliefDoc), []);
  }
});
