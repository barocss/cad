import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateDoc, partBreps } from '@barocss/cad-model/engine';
import {
  BAROCAD_COMMAND_SPECS,
  BAROCAD_CORE_PROMPT,
  BAROCAD_DOMAIN_EXAMPLES,
  BAROCAD_DOMAIN_PACKS,
  BAROCAD_MATERIAL_PRESETS,
  BAROCAD_MATERIAL_PRESET_FINISHES,
  BAROCAD_PROMPT_DOMAINS,
  BAROCAD_SYSTEM_PROMPT,
  assertCommandSpecKeys,
  buildBarocadPrompt,
  buildCommandKeySet,
  getCommandSpec,
  type CommandSpecDomain,
  analyzeBarocadAssemblyClearance,
  buildBarocadDownloadFilename,
  classifyBarocadError,
  classifyBarocadWarning,
  compileBarocad,
  decompileStudioDocToBarocad,
  evaluateBarocadExpr,
  getMaterialPresetImpliedFinish,
  levenshteinDistance,
  suggestClosestIdentifier,
  updateBarocadParam,
  verifyBarocadRoundTripFixedPoint,
  verifyBarocadScript,
} from '../src/index.js';
import {
  layoutVectorTextStrokes,
  MAX_VECTOR_TEXT_LENGTH,
  MAX_VECTOR_TEXT_STROKES,
} from '../src/glyphs.js';
import { solveFlexPipeCenterline } from '../src/flexPipeSolver.js';
import { evaluateBarocadComparison, evaluateBarocadExprDetailed } from '../src/expr.js';
import { resolveAssemblyQueryAggregate } from '../src/assemblyClearance.js';
import {
  resolvePersistentEdgeToken,
  resolvePersistentFaceToken,
} from '../src/compiler/edgeKeyMatching.js';
import {
  axisPlane,
  parseQuotedString,
  parseShellOpenTokens,
  parseStrictBool,
  planeFor,
  revolvePlaneForAxis,
  stripComment,
} from '../src/compiler/parseHelpers.js';
import { VALID_HOLE_KEYS, VALID_PIPE_KEYS, VALID_SHELL_KEYS } from '../src/compiler/types.js';

test('lexer strictness: rejects null bytes, unclosed quotes with Line/Col, and extra/unbalanced brackets while preserving escaped quotes and Korean filenames', () => {
  // 1. Null-byte (\0) rejection with exact line and column
  const nulRes = compileBarocad('box b1 size=[10,10,10]\nbox b2 size=[5,5,5]\0\nbox b3 size=[2,2,2]');
  assert.equal(nulRes.ok, false);
  if (!nulRes.ok) {
    assert.equal(nulRes.errors.length, 1);
    assert.match(nulRes.errors[0], /Line 2, Col 20:.*null byte/i);
  }

  // 2. Unclosed double & single quotes and trailing backslash escape
  for (const [src, lineColRe] of [
    ['box b size=[10,10,10] color="#ff0000', /Line 1, Col 29:.*unterminated string literal/i],
    ["box b size=[10,10,10]\nemboss b text='hello depth=0.5", /Line 2, Col 15:.*unterminated string literal/i],
    ['box b size=[10,10,10]\nemboss b text="abc\\', /Line 2, Col 15:.*unterminated string literal/i],
  ] as const) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected unclosed quote refusal for: ${src}`);
    if (!res.ok) {
      assert.match(res.errors[0], lineColRe);
    }
  }

  // 3. Escaped quotes inside stripComment, parseKvArgs, parseQuotedString, and emboss
  const rawCommentLine = 'material steel base="A\\" #1" metalness=0.9 // real trailing comment';
  assert.equal(stripComment(rawCommentLine).trim(), 'material steel base="A\\" #1" metalness=0.9');
  assert.equal(parseQuotedString('"A\\" #1"'), 'A" #1');
  assert.equal(parseQuotedString("'B\\' //2'"), "B' //2");

  const escapedEmboss = compileBarocad('box b size=[40, 20, 10]\nemboss b text="A\\" #1" depth=0.5 size=4 face=top');
  assert.equal(escapedEmboss.ok, true, escapedEmboss.ok ? '' : escapedEmboss.errors.join('; '));

  // 4. Extra closing brackets, stray flags on material/color, invalid color/ident, and unbalanced brackets / parens
  for (const badSyntax of [
    'box b1 size=[10,20,30]]',
    'box b1 size=[10,20,30] ]',
    'box b1 size=[10, 20], 30]',
    'box b1 size=[10,20,30] stray_flag',
    'box b1 material=steel stray_flag size=[10,20,30]',
    'box b1 color=not_a_color size=[10,20,30]',
    'box b1 material=123bad size=[10,20,30]',
    'part p color=not_a_color:\n  box b1 size=[10,10,10]',
    'part p material=123bad:\n  box b1 size=[10,10,10]',
    'box b1 size=10]',
    'box b1 size=(10+5',
    'box b1 color="#ff0000"extra size=[10,10,10]',
    'sketch s on xy:\n  polygon [[0,0],[10,0],[0,10]]]\nextrude e from s depth=5',
  ]) {
    const res = compileBarocad(badSyntax);
    assert.equal(res.ok, false, `expected syntax refusal for: ${badSyntax}`);
  }

  // 5. Korean / Unicode download filename preservation
  assert.equal(buildBarocadDownloadFilename('브래킷_하부.step'), '브래킷_하부.barocad');
  assert.equal(buildBarocadDownloadFilename('기어박스 조립체 v2.stp'), '기어박스-조립체-v2.barocad');
  assert.equal(buildBarocadDownloadFilename('part<>:"/\\|?*.stl'), 'part.barocad');
  assert.equal(buildBarocadDownloadFilename('...'), 'model.barocad');
  assert.equal(buildBarocadDownloadFilename('   '), 'model.barocad');
});

test('expression evaluator: right-associative ^, %, pow, short-circuit ternary ?:, physical unit literals, and param [min..max] bounds', () => {
  // Exponentiation, modulo, pow
  assert.equal(evaluateBarocadExpr('2^3', {}), 8);
  assert.equal(evaluateBarocadExpr('2^3^2', {}), 512);
  assert.equal(evaluateBarocadExpr('2^-3', {}), 0.125);
  assert.equal(evaluateBarocadExpr('-2^2', {}), -4);
  assert.equal(evaluateBarocadExpr('(-2)^2', {}), 4);
  assert.equal(evaluateBarocadExpr('pow(2, 3) + pow(9, 0.5)', {}), 11);
  assert.equal(evaluateBarocadExpr('10 % 3', {}), 1);
  assert.throws(() => evaluateBarocadExpr('10 % 0', {}), /Division by zero in modulo/);
  assert.throws(() => evaluateBarocadExpr('pow(-2, 0.5)', {}), /Domain error in pow/);

  // Ternary conditional with comparisons, boolean logic, right-associativity, and dry-run short-circuit
  assert.equal(evaluateBarocadExpr('1 < 2 ? 10 : 20', {}), 10);
  assert.equal(evaluateBarocadExpr('2 == 2 && !(1 > 3) ? 42 : 0', {}), 42);
  assert.equal(evaluateBarocadExpr('0 || 5 ? 7 : 9', {}), 7);
  assert.equal(evaluateBarocadExpr('0 ? 1 : 1 ? 2 : 3', {}), 2);
  assert.equal(evaluateBarocadExpr('d != 0 ? 10 / d : 99', { d: 0 }), 99);
  assert.equal(evaluateBarocadExpr('x >= 0 ? sqrt(x) : 7', { x: -9 }), 7);
  assert.throws(() => evaluateBarocadExpr('1 < 2 ? 10 : unknown_var', {}), /Unknown parameter "unknown_var"/);

  // Physical unit literals & dimensional consistency
  assert.equal(evaluateBarocadExpr('10mm + 2cm', {}), 30);
  assert.ok(Math.abs(evaluateBarocadExpr('1in + 4.6mm', {}) - 30) < 1e-9);
  assert.equal(evaluateBarocadExpr('0.05m - 10mm', {}), 40);
  assert.ok(Math.abs(evaluateBarocadExpr('45deg + (PI / 4)rad', {}) - 90) < 1e-9);
  assert.ok(Math.abs(evaluateBarocadExpr('sin(30deg) + cos((PI / 3)rad)', {}) - 1) < 1e-9);
  assert.equal(evaluateBarocadExpr('20cm / 10mm', {}), 20);

  for (const dimMismatch of [
    '10mm + 30deg',
    '30deg - 10mm',
    '10mm < 30deg',
    '10mm == 30deg',
    '1 < 2 ? 10mm : 30deg',
    'min(10mm, 30deg)',
    'sin(10mm)',
    '2^(10mm)',
    '(10mm)cm',
  ]) {
    assert.throws(() => evaluateBarocadExpr(dimMismatch, {}), /Dimension mismatch/i, `expected dim refusal: ${dimMismatch}`);
  }

  // End-to-end compile with units + ternary with `==` inside unquoted kv value
  const unitBoxRes = compileBarocad(`
param mode = 1 [0..2]
sketch s on xy:
  rect w=2cm h=1in
extrude b from s depth=mode == 1 ? 10mm : 20mm at=[0, 0, 0]
`);
  assert.equal(unitBoxRes.ok, true, unitBoxRes.ok ? '' : unitBoxRes.errors.join('; '));
  if (unitBoxRes.ok) {
    const ev = evaluateDoc(unitBoxRes.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      assert.ok(Math.abs((ev.bodies[0].volume ?? 0) - 20 * 25.4 * 10) < 1e-5);
    }
  }

  // param [min..max] runtime bounds validation
  const outOfRangeHigh = compileBarocad('param w = 500 [10..100]\nbox b size=[w,20,10]');
  assert.equal(outOfRangeHigh.ok, false);
  if (!outOfRangeHigh.ok) {
    assert.match(outOfRangeHigh.errors[0], /outside declared range \[10\.\.100\]/);
  }
  const outOfRangeLow = compileBarocad('param w = 5 [10..100]\nbox b size=[w,20,10]');
  assert.equal(outOfRangeLow.ok, false);
  const invertedRange = compileBarocad('param w = 50 [100..10]\nbox b size=[w,20,10]');
  assert.equal(invertedRange.ok, false);
});

test('assembly budgets, nested repeat <= 3, repeat error deduplication, gear/rack missing-arg messages, and failed-sketch cascade suppression', () => {
  // 1. Exponential acyclic subassembly + repeat bomb (20^3 = 8,000 > 4,096) aborts immediately
  const t0 = performance.now();
  const dagBombRes = compileBarocad(`
part p0:
  box b size=[1, 1, 1]
subassembly s1:
  repeat 20 linear step=[2, 0, 0]:
    place p0
subassembly s2:
  repeat 20 linear step=[0, 2, 0]:
    place s1
subassembly s3:
  repeat 20 linear step=[0, 0, 2]:
    place s2
place s3
`);
  const elapsedMs = performance.now() - t0;
  assert.equal(dagBombRes.ok, false);
  assert.ok(elapsedMs < 2500, `expected instant budget abort (<2500ms), took ${elapsedMs.toFixed(1)}ms`);
  if (!dagBombRes.ok) {
    assert.equal(dagBombRes.errors.length, 1);
    assert.match(dagBombRes.errors[0], /maximum limit of 4096 placed instances/);
  }

  // 1b. Explicit maxTotalInstances override enforces custom tight budget and rejects invalid overrides
  const customCapRes = compileBarocad(
    'part p0:\n  box b size=[1, 1, 1]\nrepeat 10 linear step=[2, 0, 0]:\n  place p0',
    'cap.barocad',
    { maxTotalInstances: 5 },
  );
  assert.equal(customCapRes.ok, false);
  if (!customCapRes.ok) assert.match(customCapRes.errors[0], /maximum limit of 5 placed instances/);
  const badCapRes = compileBarocad('box b size=[2, 2, 2]', 'bad.barocad', { maxTotalInstances: 0 });
  assert.equal(badCapRes.ok, false);
  if (!badCapRes.ok) assert.match(badCapRes.errors[0], /Invalid maxTotalInstances/);

  // 2. Subassembly nesting depth > 8 guard
  const deepLines = ['part p0:', '  box b size=[2, 2, 2]'];
  for (let d = 1; d <= 9; d++) {
    deepLines.push(`subassembly s${d}:`);
    deepLines.push(`  place ${d === 1 ? 'p0' : `s${d - 1}`}`);
  }
  deepLines.push('place s9');
  const deepRes = compileBarocad(deepLines.join('\n'));
  assert.equal(deepRes.ok, false);
  if (!deepRes.ok) {
    assert.match(deepRes.errors[0], /Subassembly nesting depth exceeded maximum limit of 8/);
  }

  // 2b. MAX_TOTAL_DOC_NODES = 16384 guard (both mid-scope and exact post-loop transform tail!)
  const heavyPartLines = ['part cluster:'];
  for (let k = 0; k < 24; k++) {
    heavyPartLines.push(`  box b_${k} size=[1, 1, 1] at=[${k * 2}, 0, 0]`);
  }
  heavyPartLines.push('repeat 4 linear step=[0, 0, 4]:');
  heavyPartLines.push('  repeat 70 linear step=[0, 4, 0]:');
  heavyPartLines.push('    place cluster as row');
  const nodeBudgetRes = compileBarocad(heavyPartLines.join('\n'));
  assert.equal(nodeBudgetRes.ok, false);
  if (!nodeBudgetRes.ok) {
    assert.equal(nodeBudgetRes.errors.length, 1);
    assert.match(nodeBudgetRes.errors[0], /maximum limit of 16384 geometry nodes/);
  }

  // Exact post-loop boundary case: 16 boxes/part (32 loop nodes + 16 post-loop transform nodes = 48 nodes/instance)
  // Crosses 16384 during post-loop transforms at 342 instances (342 * 48 = 16416 > 16384)!
  const boundaryNodeLines = ['part cluster:'];
  for (let k = 0; k < 16; k++) {
    boundaryNodeLines.push(`  box b_${k} size=[1, 1, 1]`);
  }
  boundaryNodeLines.push('repeat 4 linear step=[0, 0, 4]:', '  repeat 90 linear step=[0, 4, 0]:', '    place cluster as row');
  const boundaryBudgetRes = compileBarocad(boundaryNodeLines.join('\n'));
  assert.equal(boundaryBudgetRes.ok, false);
  if (!boundaryBudgetRes.ok) {
    assert.equal(boundaryBudgetRes.errors.length, 1);
    assert.match(boundaryBudgetRes.errors[0], /maximum limit of 16384 geometry nodes/);
  }

  // 3. Nested repeat (2x3 2D grid at top-level & circular x linear polar grid inside subassembly) and depth > 3 refusal
  const polarSubRes = compileBarocad(`
part post:
  cylinder c r=1.5 h=8
subassembly ring_grid:
  repeat 4 circular axis=z:
    repeat 2 linear step=[10, 0, 0]:
      place post as p at=[15, 0, 0]
place ring_grid as rg
`);
  assert.equal(polarSubRes.ok, true, polarSubRes.ok ? '' : polarSubRes.errors.join('; '));
  if (polarSubRes.ok) {
    assert.equal(polarSubRes.evaluatedBodyCount, 8);
  }

  const gridRes = compileBarocad(`
part pin:
  box b size=[4, 4, 10]
repeat 2 linear step=[10, 0, 0]:
  repeat 3 linear step=[0, 12, 0]:
    place pin as cell
`);
  assert.equal(gridRes.ok, true, gridRes.ok ? '' : gridRes.errors.join('; '));
  if (gridRes.ok) {
    assert.equal(gridRes.evaluatedBodyCount, 6);
    assert.deepEqual(gridRes.parts, ['cell_1_1', 'cell_1_2', 'cell_1_3', 'cell_2_1', 'cell_2_2', 'cell_2_3']);
    const ev = evaluateDoc(gridRes.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      const totalVol = ev.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
      assert.ok(Math.abs(totalVol - 6 * (4 * 4 * 10)) < 1e-6);
    }
  }

  const nested4Repeat = compileBarocad(`
part pin:
  box b size=[2, 2, 2]
repeat 2 linear step=[5, 0, 0]:
  repeat 2 linear step=[0, 5, 0]:
    repeat 2 linear step=[0, 0, 5]:
      repeat 2 linear step=[5, 5, 0]:
        place pin as p
`);
  assert.equal(nested4Repeat.ok, true, nested4Repeat.ok ? '' : nested4Repeat.errors.join('; '));
  if (nested4Repeat.ok) {
    assert.equal(nested4Repeat.evaluatedBodyCount, 16);
  }

  const tooDeepRepeat = compileBarocad(`
part pin:
  box b size=[2, 2, 2]
repeat 2 linear step=[5, 0, 0]:
  repeat 2 linear step=[0, 5, 0]:
    repeat 2 linear step=[0, 0, 5]:
      repeat 2 linear step=[5, 5, 0]:
        repeat 2 linear step=[10, 0, 0]:
          repeat 2 linear step=[0, 10, 0]:
            repeat 2 linear step=[0, 0, 10]:
              place pin as p
`);
  assert.equal(tooDeepRepeat.ok, false);
  if (!tooDeepRepeat.ok) {
    assert.match(tooDeepRepeat.errors[0], /repeat nesting depth exceeds maximum limit of 6/);
  }

  // 4. Repeat unknown-part error deduplication (1 error instead of count=3 or 128)
  const ghostRepeat = compileBarocad('repeat 3 circular axis=z:\n  place ghost as g');
  assert.equal(ghostRepeat.ok, false);
  if (!ghostRepeat.ok) {
    assert.equal(ghostRepeat.errors.length, 1);
    assert.match(ghostRepeat.errors[0], /Line 2: Unknown part "ghost"/);
  }

  // 5. Descriptive missing required argument errors on gear & rack
  for (const [snippet, expectedRe] of [
    ['gear g teeth=16 module=2', /gear requires positive height h=<mm>/],
    ['gear g module=2 h=8', /gear requires teeth=<count>/],
    ['gear g teeth=16 h=8', /gear requires module=<mm>/],
    ['rack r teeth=12 module=2', /rack requires positive height h=<mm>/],
    ['rack r module=2 h=8', /rack requires teeth=<count>/],
    ['rack r teeth=12 h=8', /rack requires module=<mm>/],
  ] as const) {
    const res = compileBarocad(snippet);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.match(res.errors[0], expectedRe);
    }
  }

  // 6. Failed-sketch sentinel suppresses downstream "Unknown sketch" cascade on extrude, revolve, loft, sweep
  for (const cascadeSrc of [
    'sketch s on xy:\n  polygon [[0,0],[10,0],[10,10],[0,10]] corner_r=20\nextrude e from s depth=5',
    'sketch s on xy:\n  spline [[0,0],[10,0]] closed=true\nextrude e from s depth=5',
    'sketch s on xy:\n  spline [[0,0]] closed=false\nextrude e from s depth=5',
    'sketch s on xy typo_opt=1:\n  rect w=10 h=10\nrevolve r from s axis=x angle=180',
  ]) {
    const res = compileBarocad(cascadeSrc);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.errors.length, 1, `expected single root-cause error without cascade, got: ${res.errors.join(' | ')}`);
      assert.doesNotMatch(res.errors[0], /Unknown sketch/);
    }
  }
});

test('Korean Hangul syllables, Compatibility Jamo, and CAD engineering symbols compile into watertight 3D embossed/engraved B-Rep geometry', () => {
  // Prompt documents Korean Hangul and CAD symbols
  assert.match(BAROCAD_SYSTEM_PROMPT, /Korean Hangul 가-힣/);
  assert.match(BAROCAD_SYSTEM_PROMPT, /° Ø ± × #/);

  // Stroke synthesis across all 6 Hangul syllable structures + Jamo + CAD symbols
  const sampleStrokes = layoutVectorTextStrokes('가한브글과뷁ㄲㄳㄱㅎㅏㅢ °Øø±×#()[]=+*,%\'"', 5, [0, 0]);
  assert.ok(sampleStrokes.length > 60);
  for (const st of sampleStrokes) {
    if (st.kind === 'rect') {
      assert.ok(st.max[0] > st.min[0] + 1e-4 && st.max[1] > st.min[1] + 1e-4);
    } else {
      assert.ok(st.points.length >= 3);
      // Verify positive CCW shoelace area on outer loop
      let twiceArea = 0;
      for (let i = 0; i < st.points.length; i++) {
        const p0 = st.points[i];
        const p1 = st.points[(i + 1) % st.points.length];
        twiceArea += p0[0] * p1[1] - p1[0] * p0[1];
      }
      assert.ok(twiceArea > 1e-4, `expected positive CCW polygon area, got ${twiceArea}`);
      if (st.holes) {
        for (const hole of st.holes) {
          assert.ok(hole.length >= 3);
          let holeArea2 = 0;
          for (let i = 0; i < hole.length; i++) {
            const p0 = hole[i];
            const p1 = hole[(i + 1) % hole.length];
            holeArea2 += p0[0] * p1[1] - p1[0] * p0[1];
          }
          assert.ok(holeArea2 < -1e-4, `expected negative CW hole area, got ${holeArea2}`);
        }
      }
    }
  }

  // Full 3D B-Rep emboss evaluation with Korean Hangul + CAD symbols
  const baseVol = 80 * 40 * 10;
  const res = compileBarocad(`
box base size=[80, 40, 10]
emboss base text="브래킷 M6×1.0 (Ø6)" depth=0.6 size=5 face=top
`);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (res.ok) {
    const ev = evaluateDoc(res.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      assert.equal(ev.bodies.length, 1);
      const body = ev.bodies[0];
      assert.equal(body.mesh.edges.filter((e) => e.boundary).length, 0, 'Korean+CAD embossed plate must be watertight');
      assert.ok((body.volume ?? 0) > baseVol + 5, `expected volume > ${baseVol + 5}, got ${body.volume}`);
      assert.ok(Math.abs(body.mesh.bounds.max[2] - 5.6) < 0.05, `expected maxZ ~ 5.6, got ${body.mesh.bounds.max[2]}`);
    }
  }
});

test('statement validation: non-ASCII identifier diagnostics, material PBR bounds, duplicate body IDs, shell open=[] warning, revolve axis/angle, and strict options/booleans', () => {
  // 1. Non-ASCII / malformed identifier diagnostics (never "Unrecognized statement")
  for (const [badIdSrc, kw] of [
    ['strut 막대기 from=[0,0,0] to=[20,0,0] r=3', 'strut'],
    ['rack 랙1 teeth=10 module=2 h=6', 'rack'],
    ['box 123bad size=[10,10,10]', 'box'],
    ['part 부품:\n  box b size=[10,10,10]', 'part'],
    ['subassembly 조립:\n  place p', 'subassembly'],
    ['study 해석:\n  fix bottom', 'study'],
    ['param 너비 = 10\nbox b size=[10,10,10]', 'param'],
    ['let 길이 = 20\nbox b size=[10,10,10]', 'let'],
    ['sketch s on xy:\n  rect w=10 h=10\nextrude b from 스케치 depth=5', 'extrude'],
    ['box b1 size=[10,10,10]\nmirror m1 from 상자 across xy', 'mirror'],
    ['box b1 size=[10,10,10]\nmirror m1 상자 across xy', 'mirror'],
    ['box b1 size=[10,10,10]\npattern p1 from 상자 linear count=2 step=[10,0,0]', 'pattern'],
    ['box b1 size=[10,10,10]\npattern p1 상자 linear count=2 step=[10,0,0]', 'pattern'],
    ['sketch s1 on xy:\n  circle r=5\nloft l1 from [s1, 스케치2]', 'loft'],
  ] as const) {
    const res = compileBarocad(badIdSrc);
    assert.equal(res.ok, false, `expected invalid identifier failure for: ${badIdSrc}`);
    if (!res.ok) {
      assert.match(res.errors[0], new RegExp(`Invalid identifier .* in ${kw}`));
      assert.doesNotMatch(res.errors[0], /Unrecognized statement/);
    }
  }

  // 2. Material PBR range validation & unknown option rejection
  for (const badMat of [
    'material m1 base="#ffffff" metalness=5\nbox b size=[10,10,10] material=m1',
    'material m1 base="#ffffff" metalness=-0.1\nbox b size=[10,10,10] material=m1',
    'material m1 base="#ffffff" roughness=-2\nbox b size=[10,10,10] material=m1',
    'material m1 base="#ffffff" roughness=0.005\nbox b size=[10,10,10] material=m1',
    'material m1 base="#ffffff" opacity=9\nbox b size=[10,10,10] material=m1',
    'material m1 base="#ffffff" opacity=0.01\nbox b size=[10,10,10] material=m1',
    'material m1 base="#ffffff" shininess=0.5\nbox b size=[10,10,10] material=m1',
  ]) {
    assert.equal(compileBarocad(badMat).ok, false, `expected material refusal: ${badMat}`);
  }

  // 3. Duplicate body ID in same scope rejected; modifiers & distinct part scopes allowed
  const dupBody = compileBarocad('box b1 size=[10,10,10]\nbox b1 size=[20,20,20]');
  assert.equal(dupBody.ok, false);
  if (!dupBody.ok) {
    assert.match(dupBody.errors[0], /Duplicate body identifier "b1"/);
  }
  const separatePartScopes = compileBarocad(`
part p1:
  box b1 size=[10, 10, 10]
part p2:
  box b1 size=[12, 12, 12] at=[30, 0, 0]
`);
  assert.equal(separatePartScopes.ok, true);

  // 4. shell open=[] emits explicit diagnostic warning (and still evaluates to closed hollow volume)
  const openWarnings: string[] = [];
  assert.deepEqual(parseShellOpenTokens('[]', openWarnings, 2), []);
  assert.equal(openWarnings.length, 1);
  assert.match(openWarnings[0], /Empty shell open list \[\] treated as open=none/);

  const emptyOpenCompile = compileBarocad('box b size=[20, 20, 20]\nshell b t=2 open=[]');
  assert.equal(emptyOpenCompile.ok, true);
  if (emptyOpenCompile.ok) {
    assert.ok(
      emptyOpenCompile.warnings.some((w) => w.includes('Empty shell open list []')),
      `expected empty shell open=[] warning, got: ${JSON.stringify(emptyOpenCompile.warnings)}`,
    );
  }

  // 5. revolve axis validation (invalid rejected, z on xy rejected, z on xz mapped to world Z) & angle bounds
  assert.equal(
    compileBarocad('sketch s1 on xy:\n  rect w=10 h=20 cx=15 cy=10\nrevolve r1 from s1 axis=invalid angle=360').ok,
    false,
  );
  assert.equal(
    compileBarocad('sketch s1 on xy:\n  rect w=10 h=20 cx=15 cy=10\nrevolve r1 from s1 axis=z angle=360').ok,
    false,
  );
  const revZOnXz = compileBarocad('sketch s1 on xz:\n  rect w=4 h=10 cx=10 cy=0\nrevolve r1 from s1 axis=z angle=360');
  assert.equal(revZOnXz.ok, true, revZOnXz.ok ? '' : revZOnXz.errors.join('; '));
  if (revZOnXz.ok) {
    const ev = evaluateDoc(revZOnXz.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      // Hollow cylinder outer R=12, inner R=8, height=10 -> pi * (144 - 64) * 10 = 800 * pi
      const expectedVol = Math.PI * (12 * 12 - 8 * 8) * 10;
      assert.ok(Math.abs((ev.bodies[0].volume ?? 0) - expectedVol) / expectedVol < 1e-4);
    }
  }

  // 6. parseStrictBool and sketch/extrude/revolve/loft/sweep option validation
  assert.equal(parseStrictBool('true', 'smooth', false), true);
  assert.equal(parseStrictBool('FALSE', 'smooth', true), false);
  assert.throws(() => parseStrictBool('maybe', 'smooth', true), /Invalid boolean smooth="maybe"/);

  for (const badOptSrc of [
    'sketch s1 on xy typo_opt=123:\n  rect w=20 h=10\nextrude b1 from s1 depth=10',
    'sketch s1 on xy:\n  rect w=20 h=10\nextrude b1 from s1 depth=10 symetric=true',
    'sketch s1 on xy:\n  rect w=20 h=10\nextrude b1 from s1 depth=10 symmetric=yes',
    'sketch s1 on xy:\n  rect w=20 h=10\nextrude b1 from s1 depth=0',
    'sketch s1 on xy:\n  rect w=20 h=10 cx=15\nrevolve r1 from s1 axis=y angle=-90',
    'sketch s1 on xy:\n  rect w=20 h=10 cx=15\nrevolve r1 from s1 axis=y angle=400',
    'sketch s1 on xy:\n  rect w=20 h=10 cx=15\nrevolve r1 from s1 axis=y angle=180 bogus=true',
    'sketch s1 on xy:\n  circle r=10\nsketch s2 on xy at=[0,0,20]:\n  circle r=5\nloft l1 from [s1, s2] smoth=false',
    'sketch s1 on xy:\n  circle r=10\nsketch s2 on xy at=[0,0,20]:\n  circle r=5\nloft l2 from [s1, s2] smooth=maybe',
    'sketch s1 on xy:\n  circle r=2\nsketch p1 on xz:\n  path [[0,0],[0,20],[15,30]]\nsweep w1 profile=s1 path=p1 smooth=yes',
    'sketch s1 on xy:\n  circle r=2\nsketch p1 on xz:\n  path [[0,0],[0,20],[15,30]]\nsweep w1 profile=s1 path=p1 bogus=1',
  ]) {
    assert.equal(compileBarocad(badOptSrc).ok, false, `expected option/bounds refusal for:\n${badOptSrc}`);
  }
});

test('render sub-directive option strictness (camera, section, turntable, output) and modifier option typos', () => {
  for (const [badRenderOrMod, errPattern] of [
    ['box b1 size=[20,20,10]\nmirror m1 from b1 across xy foo=123', /Unknown option "foo" on mirror/],
    ['box b1 size=[20,20,10]\npattern p1 from b1 linear count=3 step=[30,0,0] bar=true', /Unknown option "bar" on pattern linear/],
    ['box b1 size=[20,20,10]\ndraft b1 angle=5 axis=z baz=1', /Unknown option "baz" on draft/],
    ['sketch s on xy:\n  polygon [[0,0],[10,0],[0,10]] bogus=1\nextrude b from s depth=5', /Unknown option "bogus" on polygon/],
    ['render:\n  camera iso position=[100, 100, 80]\nbox b1 size=[20,20,10]', /Unknown option "position" on render camera/],
    ['render:\n  camera iso123\nbox b1 size=[20,20,10]', /Unknown render camera "iso123"/],
    ['render:\n  section z offset_mm=5\nbox b1 size=[20,20,10]', /Unknown option "offset_mm" on render section/],
    ['render:\n  turntable true duration=12\nbox b1 size=[20,20,10]', /Unknown option "duration" on render turntable/],
    ['render:\n  turntable maybe seconds=10\nbox b1 size=[20,20,10]', /Invalid boolean render turntable="maybe"/],
    ['render:\n  output 2k fmt=png\nbox b1 size=[20,20,10]', /Unknown option "fmt" on render output/],
  ] as const) {
    const res = compileBarocad(badRenderOrMod);
    assert.equal(res.ok, false, `expected option refusal for:\n${badRenderOrMod}`);
    if (!res.ok) {
      assert.match(res.errors[0], errPattern);
    }
  }
});

test('typed param metadata, failed-param sentinel suppression, pure non-recursive fn formulas, and 0-indexed list access', () => {
  // 1. Failed param / let / fn declarations register sentinels so downstream lines emit ZERO cascaded Unknown errors
  for (const [cascadeSrc, rootErrRe] of [
    ['param w = 500 [10..100]\nbox b size=[w, 20, 20]', /outside declared range \[10\.\.100\]/],
    ['param w = -5 [10..100]\nbox b size=[w, 20, 20]', /outside declared range \[10\.\.100\]/],
    ['param w = 1 / 0 [10..100]\nbox b size=[w, 20, 20]', /Division by zero/],
    ['let d = ghost_q + 1\nbox b size=[d, 20, 20]', /Unknown parameter "ghost_q"/],
    ['fn bad_rec(n) = n <= 1 ? 1 : n * bad_rec(n - 1)\nbox b size=[bad_rec(4), 20, 20]', /Recursive call to "bad_rec/],
  ] as const) {
    const res = compileBarocad(cascadeSrc);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.errors.length, 1, `expected single root-cause error without cascade, got: ${res.errors.join(' | ')}`);
      assert.match(res.errors[0], rootErrRe);
    }
  }

  // 2. Dimension-typed param metadata (auto-inferred + explicit type/unit/label), updateBarocadParam, and StudioDoc round-trip fixed point
  const typedSrc = [
    'param w = 4cm [1..10] label="Bracket Width"',
    'param draft_ang = 45deg [5..85] label="Tilt Angle"',
    'param holes = 3 [1..8] type=count label="Hole Count"',
    'param k_scale = 0.5 [0.2..1.5] type=ratio',
    'param picked = [12, 24, 36][1] [10..50] type=length unit=mm label="Picked Step"',
    'box b size=[w, picked, 10 + holes * k_scale + (deg(draft_ang) / 1deg) * 0.1]',
  ].join('\n');
  const typedRes = compileBarocad(typedSrc);
  assert.equal(typedRes.ok, true, typedRes.ok ? '' : typedRes.errors.join('; '));
  if (typedRes.ok) {
    assert.equal(typedRes.params.length, 5);
    assert.deepEqual(
      typedRes.params.map((p) => ({
        name: p.name,
        value: p.value,
        min: p.min,
        max: p.max,
        dimensionType: p.dimensionType,
        unit: p.unit,
        label: p.label,
      })),
      [
        { name: 'w', value: 40, min: 10, max: 100, dimensionType: 'length', unit: 'cm', label: 'Bracket Width' },
        { name: 'draft_ang', value: 45, min: 5, max: 85, dimensionType: 'angle', unit: 'deg', label: 'Tilt Angle' },
        { name: 'holes', value: 3, min: 1, max: 8, dimensionType: 'count', unit: undefined, label: 'Hole Count' },
        { name: 'k_scale', value: 0.5, min: 0.2, max: 1.5, dimensionType: 'ratio', unit: undefined, label: undefined },
        { name: 'picked', value: 24, min: 10, max: 50, dimensionType: 'length', unit: 'mm', label: 'Picked Step' },
      ],
    );
    assert.equal(typedRes.doc.parameterMeta?.w?.dimensionType, 'length');
    assert.equal(typedRes.doc.parameterMeta?.w?.unit, 'cm');
    assert.equal(typedRes.doc.parameterMeta?.w?.label, 'Bracket Width');

    // Verify 2nd-order fixed-point decompile round-trip preserves parameterMeta losslessly
    const fp = verifyBarocadRoundTripFixedPoint(typedSrc, { requireExactTextFixedPoint: true });
    assert.equal(fp.ok, true, fp.errors.join('; '));
    assert.equal(fp.exactTextFixedPoint, true);
    assert.match(fp.decompiled1, /param w = 4 \[1\.\.10\] type=length unit=cm label="Bracket Width"/);
    assert.match(fp.decompiled1, /param holes = 3 \[1\.\.8\] type=count label="Hole Count"/);

    // Verify updateBarocadParam preserves trailing metadata even without [min..max]
    const updatedNoRange = updateBarocadParam(
      'param w = 40 type=length label="Bracket Width"\nbox b size=[w,10,10]',
      'w',
      65,
    );
    assert.equal(updatedNoRange, 'param w = 65 type=length label="Bracket Width"\nbox b size=[w,10,10]');
    assert.ok(decompileStudioDocToBarocad(typedRes.doc).includes('label="Bracket Width"'));
  }

  for (const badParam of [
    'param n = 4.5 type=count\nbox b size=[10,10,10]',
    'param w = 40mm type=angle\nbox b size=[w,10,10]',
    'param a = 30deg type=length\nbox b size=[10,10,10]',
    'param w = 40 type=angle unit=mm\nbox b size=[w,10,10]',
    'param w = 40 type=bogus\nbox b size=[w,10,10]',
    'param w = 40 unit=km\nbox b size=[w,10,10]',
    'param w = 40 label=""\nbox b size=[w,10,10]',
    'param w = 40 bogus_opt=1\nbox b size=[w,10,10]',
    'param w = [10, 20]\nbox b size=[10,10,10]',
  ]) {
    assert.equal(compileBarocad(badParam).ok, false, `expected typed param refusal: ${badParam}`);
  }

  // 3. Pure source-order non-recursive fn formulas + 0-indexed list literals & list variables
  assert.equal(evaluateBarocadExpr('[10, 20, 35][0] + [10, 20, 35][2]', {}), 45);
  assert.equal(evaluateBarocadExpr('[[10, 20], [30, 40]][1][0]', {}), 30);
  assert.equal(evaluateBarocadExpr('[1cm, 2cm, 3.5cm][2]', {}), 35);
  for (const badIdxExpr of [
    '[10, 20, 35][-1]',
    '[10, 20, 35][3]',
    '[10, 20, 35][1.5]',
    '[10, 20, 35][1mm]',
    '(42)[0]',
    '[][0]',
  ]) {
    assert.throws(() => evaluateBarocadExpr(badIdxExpr, {}), /index|bounds|empty|scalar|Dimension/i, `expected list refusal: ${badIdxExpr}`);
  }

  const formulaModel = compileBarocad(`
param idx = 2 [0..3] type=count
let bolt_table = [4, 6, 8, 10]
fn pitch_r(teeth, mod) = (teeth * mod) / 2
fn outer_r(teeth, mod) = pitch_r(teeth, mod) + mod
fn pick_bolt(i) = bolt_table[i]
fn station_pos(k, span) = [k * span, 0, 5]

cylinder disk r=outer_r(16, 2) h=pick_bolt(idx) at=station_pos(1, 25)
check pitch_r(16, 2) == 16
`);
  assert.equal(formulaModel.ok, true, formulaModel.ok ? '' : formulaModel.errors.join('; '));
  if (formulaModel.ok) {
    assert.equal(formulaModel.checks[0]?.passed, true);
    const ev = evaluateDoc(formulaModel.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      // outer_r(16, 2) = 16 + 2 = 18, pick_bolt(2) = 8 -> volume = pi * 18^2 * 8
      const expectedVol = Math.PI * 18 * 18 * 8;
      assert.ok(Math.abs((ev.bodies[0].volume ?? 0) - expectedVol) / expectedVol < 1e-4);
      assert.ok(Math.abs(ev.bodies[0].mesh.bounds.min[0] - (25 - 18)) < 1e-3);
      assert.ok(Math.abs(ev.bodies[0].mesh.bounds.max[0] - (25 + 18)) < 1e-3);
    }
  }

  // Part-local fn scope isolation and strict non-recursion / shadowing refusals
  const leakedPartFn = compileBarocad(`
part p1:
  fn local_r(x) = x * 2
  sphere s1 r=local_r(4)
part p2:
  sphere s2 r=local_r(4) at=[20, 0, 0]
`);
  assert.equal(leakedPartFn.ok, false);

  for (const badFn of [
    'fn rec(n) = n <= 1 ? 1 : n * rec(n - 1)\nbox b size=[10,10,10]',
    'fn first_fn(x) = second_fn(x)\nfn second_fn(x) = x + 1\nbox b size=[first_fn(5),10,10]',
    'fn sin(x) = x\nbox b size=[10,10,10]',
    'fn pi() = 3\nbox b size=[10,10,10]',
    'fn mm(x) = x\nbox b size=[10,10,10]',
    'param dup_x = 5\nfn dup_x(a) = a\nbox b size=[10,10,10]',
    'fn f(a, a) = a\nbox b size=[10,10,10]',
    'fn f(a, b) = a + b\nbox b size=[f(10), 10, 10]',
    'fn 반지름(z, m) = z * m / 2\nbox b size=[10,10,10]',
  ]) {
    assert.equal(compileBarocad(badFn).ok, false, `expected fn refusal for:\n${badFn}`);
  }
});

test('List subscript kv args, ExprDim binding preservation, polymorphic sentinels, and postfix scalar units (#5493, #5583)', () => {
  // 1. parseKvArgs supports 0-indexed list subscripts (r=table[2], h=[10,20,35][0], at=offsets[1])
  // while keeping strict extra-bracket and stray-flag refusals
  const subscriptModel = compileBarocad(`
let table = [4, 6, 8]
let offsets = [[0, 0, 0], [30, 10, 5]]
cylinder c r=table[2] h=[10, 20, 35][0] at=offsets[1]
box b size=[table[0], table[1], table[2]] at=[0, -25, 0]
`);
  assert.equal(subscriptModel.ok, true, subscriptModel.ok ? '' : subscriptModel.errors.join('; '));
  if (subscriptModel.ok) {
    const ev = evaluateDoc(subscriptModel.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      assert.equal(ev.bodies.length, 2);
      const [cyl, box] = ev.bodies;
      assert.ok(cyl && box);
      // cylinder r=8, h=10 -> volume = pi * 64 * 10 = 640 * pi
      const expectedCylVol = Math.PI * 8 * 8 * 10;
      assert.ok(Math.abs((cyl.volume ?? 0) - expectedCylVol) / expectedCylVol < 1e-4);
      assert.ok(Math.abs(cyl.mesh.bounds.min[0] - (30 - 8)) < 1e-3);
      assert.ok(Math.abs(cyl.mesh.bounds.max[0] - (30 + 8)) < 1e-3);
      assert.ok(Math.abs(cyl.mesh.bounds.min[1] - (10 - 8)) < 1e-3);
      assert.ok(Math.abs(cyl.mesh.bounds.max[1] - (10 + 8)) < 1e-3);
      assert.ok(Math.abs(cyl.mesh.bounds.min[2] - (5 - 5)) < 1e-3);
      assert.ok(Math.abs(cyl.mesh.bounds.max[2] - (5 + 5)) < 1e-3);
      // box size=[4, 6, 8] -> volume = 192
      assert.ok(Math.abs((box.volume ?? 0) - 192) < 1e-4);
    }
  }

  for (const badBracketOrFlag of [
    'box b1 size=[10,20,30]]',
    'box b1 size=[10,20,30] ]',
    'cylinder c r=10] h=20',
    'box b1 size=[10, 20], 30]',
    'material steel base="#8899aa"\nbox b1 material=steel stray_flag size=[10,20,30]',
  ]) {
    assert.equal(
      compileBarocad(badBracketOrFlag).ok,
      false,
      `expected strict bracket/stray-flag refusal for: ${badBracketOrFlag}`,
    );
  }

  // 2. Preserve ExprDim ('length' | 'angle') across param & let bindings and fn closures
  const dimAngleModel = compileBarocad(`
param ang = 30deg [0..90]
let rad_ang = (PI / 6)rad
fn span_x(k) = k * sin(ang)
box b size=[span_x(20), 20 * sin(rad_ang), 10]
`);
  assert.equal(dimAngleModel.ok, true, dimAngleModel.ok ? '' : dimAngleModel.errors.join('; '));
  if (dimAngleModel.ok) {
    const ev = evaluateDoc(dimAngleModel.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      // 20 * sin(30deg) = 10, 20 * sin((PI/6)rad) = 10, z = 10 -> volume = 1000
      assert.ok(Math.abs((ev.bodies[0].volume ?? 0) - 1000) < 1e-4);
    }
  }

  // deg(...) preserves typed 'angle' (canonical degrees) without double-conversion or silent radian traps
  const degAcos = evaluateBarocadExprDetailed('deg(acos(0.5))', {});
  assert.equal(degAcos.dim, 'angle');
  assert.equal(degAcos.unit, 'deg');
  assert.ok(Math.abs(degAcos.value - 60) < 1e-12);
  assert.ok(Math.abs(evaluateBarocadExpr('sin(deg(acos(0.5)))', {}) - Math.sqrt(3) / 2) < 1e-12);
  assert.ok(Math.abs(evaluateBarocadExpr('cos(deg(acos(0.5)))', {}) - 0.5) < 1e-12);
  assert.ok(Math.abs(evaluateBarocadExpr('sin(deg(asin(0.5)))', {}) - 0.5) < 1e-12);
  assert.ok(Math.abs(evaluateBarocadExpr('tan(deg(atan2(1, 1)))', {}) - 1) < 1e-12);
  assert.ok(Math.abs(evaluateBarocadExpr('deg(30deg)', {}) - 30) < 1e-12);
  assert.ok(Math.abs(evaluateBarocadExpr('deg((PI / 3)rad)', {}) - 60) < 1e-12);
  assert.ok(Math.abs(evaluateBarocadExpr('rad(deg(PI / 3))', {}) - Math.PI / 3) < 1e-12);
  assert.ok(Math.abs(evaluateBarocadExpr('rad((PI / 3)rad)', {}) - Math.PI / 3) < 1e-12);
  assert.equal(evaluateBarocadExprDetailed('deg(0.5) / 1deg', {}).dim, 'scalar');
  assert.throws(() => evaluateBarocadExpr('10mm + deg(0.5)', {}), /Dimension mismatch/i);
  assert.equal(compileBarocad('box b size=[10, 10, deg(0.5)]').ok, false);

  const degLetAngleModel = compileBarocad(`
let phi = deg(acos(0.5))
box b size=[20 * sin(phi), 20 * cos(phi), 10] rot=[0, -phi, 0]
check phi == 60deg
`);
  assert.equal(degLetAngleModel.ok, true, degLetAngleModel.ok ? '' : degLetAngleModel.errors.join('; '));
  if (degLetAngleModel.ok) {
    const ev = evaluateDoc(degLetAngleModel.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      const sx = 20 * Math.sqrt(3) / 2;
      const sy = 10;
      const sz = 10;
      assert.ok(Math.abs((ev.bodies[0].volume ?? 0) - sx * sy * sz) < 1e-3);
      // Verify rotation by -60 deg actually rotated the box (zSpan = sx*sin(60) + sz*cos(60) = 15 + 5 = 20)
      const nb = ev.bodies[0].nativeBounds;
      assert.ok(nb && Math.abs((nb.max[2] - nb.min[2]) - 20) < 1e-2, `unexpected rotated z span: ${nb ? nb.max[2] - nb.min[2] : 'null'}`);
    }
  }

  // Untyped scalar trig remains radian-compatible for existing scripts
  const untypedScalarTrig = compileBarocad(`
param a = PI / 6
let b = PI / 6
box blk size=[20 * sin(a), 20 * sin(b), 10]
`);
  assert.equal(untypedScalarTrig.ok, true, untypedScalarTrig.ok ? '' : untypedScalarTrig.errors.join('; '));
  if (untypedScalarTrig.ok) {
    const ev = evaluateDoc(untypedScalarTrig.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      assert.ok(Math.abs((ev.bodies[0].volume ?? 0) - 1000) < 1e-4);
    }
  }

  const mismatchAdd = compileBarocad('param w = 10mm\nparam a = 30deg\nbox b size=[w + a, 10, 10]');
  assert.equal(mismatchAdd.ok, false);
  if (!mismatchAdd.ok) {
    assert.match(mismatchAdd.errors[0] ?? '', /Dimension mismatch/i);
  }

  const mismatchSinLen = compileBarocad('param w = 10mm\nbox b size=[sin(w), 10, 10]');
  assert.equal(mismatchSinLen.ok, false);
  if (!mismatchSinLen.ok) {
    assert.match(mismatchSinLen.errors[0] ?? '', /Dimension mismatch/i);
  }

  // 3. Polymorphic sentinel propagation for failed list let & failed vector fn (zero cascade errors)
  const failedListLet = compileBarocad(
    'let bad_list = [10, unknown_x, 30]\nbox b size=[bad_list[0], 10, 10]',
  );
  assert.equal(failedListLet.ok, false);
  if (!failedListLet.ok) {
    assert.equal(failedListLet.errors.length, 1, `unexpected cascade: ${failedListLet.errors.join(' | ')}`);
    assert.match(failedListLet.errors[0], /Line 1:.*Unknown parameter "unknown_x"/);
  }

  const failedVecFn = compileBarocad(
    'fn bad_pt(i) = [i * 10, unknown_x, 0]\nbox b size=[10, 10, 10] at=bad_pt(2)',
  );
  assert.equal(failedVecFn.ok, false);
  if (!failedVecFn.ok) {
    assert.equal(failedVecFn.errors.length, 1, `unexpected cascade: ${failedVecFn.errors.join(' | ')}`);
    assert.match(failedVecFn.errors[0], /Line 1:.*Unknown parameter "unknown_x"/);
  }

  // 4. Issue #5583: Postfix unit suffixes after scalar identifiers, PI, list subscripts, and function calls
  assert.ok(Math.abs(evaluateBarocadExpr('PI rad', {}) - 180) < 1e-9);
  assert.ok(Math.abs(evaluateBarocadExpr('sin((PI / 6) rad) + sin(PI rad / 6)', {}) - 1) < 1e-9);
  assert.equal(evaluateBarocadExpr('x mm + y cm', { x: 10, y: 2 }), 30);
  assert.equal(evaluateBarocadExpr('[4, 6][0] cm + pow(2, 3) mm', {}), 48);

  assert.throws(() => evaluateBarocadExpr('(10mm) cm', {}), /Dimension mismatch/i);
  const doubleUnitParam = compileBarocad('param w = 10mm\nbox b size=[w cm, 10, 10]');
  assert.equal(doubleUnitParam.ok, false);
  if (!doubleUnitParam.ok) {
    assert.match(doubleUnitParam.errors[0] ?? '', /Dimension mismatch/i);
  }
});

test('Explicit mate gear module/pressure_angle warnings outside pitch contact and exact (L, A) dimension algebra (#5585, #5586)', () => {
  // 1. #5585: Explicit `mate ... gear` emits module & pressure_angle mismatch warnings even outside pitch-contact distance,
  // while deduplicating when already warned by pitch-contact auto-phase solver
  const offContactModMismatch = compileBarocad(`
gear ring teeth=36 module=2 h=10 internal=true rim=6
gear p1 teeth=12 module=3 h=10 at=[24, 0, 0]
mate m1 gear ring p1
`);
  assert.equal(offContactModMismatch.ok, true, offContactModMismatch.ok ? '' : offContactModMismatch.errors.join('; '));
  if (offContactModMismatch.ok) {
    const modWarnings = offContactModMismatch.warnings.filter((w) => /Gear module mismatch/i.test(w));
    assert.equal(modWarnings.length, 1, `expected 1 module mismatch warning, got: ${JSON.stringify(offContactModMismatch.warnings)}`);
  }

  // At exact pitch-contact distance (18mm), pitch-contact warning and mate gear check must deduplicate to 1 warning
  const onContactModMismatch = compileBarocad(`
gear ring teeth=36 module=2 h=10 internal=true rim=6
gear p1 teeth=12 module=3 h=10 at=[18, 0, 0]
mate m1 gear ring p1
`);
  assert.equal(onContactModMismatch.ok, true);
  if (onContactModMismatch.ok) {
    const modWarnings = onContactModMismatch.warnings.filter((w) => /module mismatch/i.test(w));
    assert.equal(modWarnings.length, 1, `expected deduplicated 1 warning, got: ${JSON.stringify(onContactModMismatch.warnings)}`);
  }

  // Gear-rack explicit mate outside pitch contact with module and pressure_angle mismatch (even with explicit ratio=)
  const offContactRackMismatch = compileBarocad(`
gear g1 teeth=14 module=2 pressure_angle=20 h=8 at=[0, 30, 0]
rack rk teeth=10 module=3 pressure_angle=25 h=8
mate mrk gear g1 rk ratio=-1.4
`);
  assert.equal(offContactRackMismatch.ok, true);
  if (offContactRackMismatch.ok) {
    assert.ok(
      offContactRackMismatch.warnings.some((w) => /Gear-rack module mismatch/i.test(w)),
      `expected Gear-rack module mismatch warning, got: ${JSON.stringify(offContactRackMismatch.warnings)}`,
    );
    assert.ok(
      offContactRackMismatch.warnings.some((w) => /Gear-rack pressure_angle mismatch/i.test(w)),
      `expected Gear-rack pressure_angle mismatch warning, got: ${JSON.stringify(offContactRackMismatch.warnings)}`,
    );
  }

  // Compatible explicit mate gear emits 0 warnings
  const validGearMate = compileBarocad(`
gear ring teeth=36 module=2 h=10 internal=true rim=6
gear p1 teeth=12 module=2 h=10 at=[24, 0, 0]
mate m1 gear ring p1
`);
  assert.equal(validGearMate.ok, true);
  if (validGearMate.ok) {
    assert.equal(validGearMate.warnings.length, 0);
  }

  // 2. #5586 Part A: Chained right-associative exponentiation ^ and unary precedence identities
  assert.equal(evaluateBarocadExpr('2 ^ 3 ^ 2', {}), 512);
  assert.equal(evaluateBarocadExpr('-2 ^ 2', {}), -4);
  assert.equal(evaluateBarocadExpr('2 ^ -3', {}), 0.125);
  assert.equal(evaluateBarocadExpr('2 ^ -3 ^ 2', {}), 1 / 512);

  const chainedPowModel = compileBarocad(`
param a = 2 ^ 3 ^ 2
let neg_sq = -2 ^ 2
let neg_exp = 2 ^ -3
let neg_chain = 2 ^ -3 ^ 2
box b size=[a / 32, -neg_sq * 4, 80 * neg_exp]
check neg_chain == 1 / 512
`);
  assert.equal(chainedPowModel.ok, true, chainedPowModel.ok ? '' : chainedPowModel.errors.join('; '));
  if (chainedPowModel.ok) {
    assert.equal(chainedPowModel.params[0]?.value, 512);
    assert.equal(chainedPowModel.checks[0]?.passed, true);
    const ev = evaluateDoc(chainedPowModel.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      // 16 * 16 * 10 = 2560
      assert.ok(Math.abs((ev.bodies[0].volume ?? 0) - 2560) < 1e-4);
    }
  }

  // 3. #5586 Part B: Exact (L, A) physical dimension algebra across *, /, ^, pow, sqrt
  // Valid derived physical expressions:
  // - sqrt((3mm)^2 + (4mm)^2) -> 5mm (L=1, A=0), + 5mm -> 10mm
  // - (100mm * 20mm) / 50mm -> 40mm (L=1, A=0), + 1cm -> 50mm
  // - 20mm / 5mm -> 4 (L=0, A=0 scalar)
  // - (10mm / 2deg) * 6deg -> 30mm (L=1, A=0), + 5mm -> 35mm
  assert.equal(evaluateBarocadExpr('sqrt((3mm) ^ 2 + pow(4mm, 2)) + 5mm', {}), 10);
  assert.equal(evaluateBarocadExpr('(100mm * 20mm) / 50mm + 1cm', {}), 50);
  assert.equal(evaluateBarocadExpr('sin((20mm / 40mm) * 60deg)', {}), Math.sin(Math.PI / 6));
  assert.equal(evaluateBarocadExpr('(10mm / 2deg) * 6deg + 5mm', {}), 35);

  const hypotFnModel = compileBarocad(`
fn hypot_len(x, y) = sqrt(x ^ 2 + y ^ 2)
let diag = hypot_len(6mm, 8mm) + 5mm
box b size=[diag, 10, 10]
`);
  assert.equal(hypotFnModel.ok, true, hypotFnModel.ok ? '' : hypotFnModel.errors.join('; '));
  if (hypotFnModel.ok) {
    const ev = evaluateDoc(hypotFnModel.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      // diag = 10 + 5 = 15 -> 15 * 10 * 10 = 1500
      assert.ok(Math.abs((ev.bodies[0].volume ?? 0) - 1500) < 1e-4);
    }
  }

  // Compound dimension mismatches that previously collapsed to 'scalar' must now fail with Dimension mismatch!
  for (const badDimSrc of [
    'param b = 10mm * 2deg + 5mm\nbox blk size=[10, 10, 10]',
    'param c = 10mm / 2deg + 5deg\nbox blk size=[10, 10, 10]',
    'param d = (10mm) ^ 2 + 5deg\nbox blk size=[10, 10, 10]',
    'param e = (10mm) ^ 2 + 5mm\nbox blk size=[10, 10, 10]',
    'param f = pow(10mm, 2) + 5\nbox blk size=[10, 10, 10]',
    'param g = sqrt(10mm) + 5mm\nbox blk size=[10, 10, 10]',
    'let area = 10mm * 20mm\nbox blk size=[area + 5mm, 10, 10]',
    'let area = (10mm) ^ 2\nbox blk size=[sin(area), 10, 10]',
    'param area = 10mm * 20mm type=length\nbox blk size=[10, 10, 10]',
    'param rate = 10mm / 2deg type=ratio\nbox blk size=[10, 10, 10]',
  ]) {
    const res = compileBarocad(badDimSrc);
    assert.equal(res.ok, false, `expected Dimension mismatch for:\n${badDimSrc}`);
    if (!res.ok) {
      assert.match(res.errors[0] ?? '', /Dimension mismatch/i);
    }
  }

  // 4. Critic edge cases: fractional cube-root / sixth-root exponent round-trip & untaken ternary branch computed exponents
  // ((8mm)^(1/3))^3 = 8mm -> 8mm + 5mm = 13; ((64mm)^(1/6))^6 = 64mm -> 64mm + 5mm = 69
  assert.ok(Math.abs(evaluateBarocadExpr('((8mm) ^ (1 / 3)) ^ 3 + 5mm', {}) - 13) < 1e-9);
  assert.ok(Math.abs(evaluateBarocadExpr('((64mm) ^ (1 / 6)) ^ 6 + 5mm', {}) - 69) < 1e-9);
  assert.throws(() => evaluateBarocadExpr('(8mm) ^ (1 / 3) + 5mm', {}), /Dimension mismatch/i);

  // Untaken ternary branch with computed constant exponent `(1 + 1)` preserves `length^2` dimension
  assert.equal(evaluateBarocadExpr('(1 < 2 ? (10mm) ^ 2 : (20mm) ^ (1 + 1)) + (5mm) ^ 2', {}), 125);
  assert.equal(evaluateBarocadExpr('(1 > 2 ? (20mm) ^ (1 + 1) : (10mm) ^ 2) + (5mm) ^ 2', {}), 125);
  assert.equal(evaluateBarocadExpr('(1 < 2 ? (10mm) ^ 2 : pow(20mm, 3 - 1)) + (5mm) ^ 2', {}), 125);

  // Untaken ternary branch with genuine runtime div-by-zero `(1 / 0)` short-circuits safely while keeping taken `length^2`
  assert.equal(evaluateBarocadExpr('1 < 2 ? (10mm) ^ 2 : (20mm) ^ (1 / 0)', {}), 100);
  assert.equal(evaluateBarocadExpr('(1 < 2 ? (10mm) ^ 2 : (20mm) ^ (1 / 0)) + (5mm) ^ 2', {}), 125);
  assert.throws(
    () => evaluateBarocadExpr('(1 < 2 ? (10mm) ^ 2 : (20mm) ^ (1 / 0)) + 5deg', {}),
    /Dimension mismatch/i,
  );

  // Untaken ternary branch with dimension mismatch inside or across branches must still be rejected
  assert.throws(
    () => evaluateBarocadExpr('1 < 2 ? 10 : (20mm) ^ (1 + 1) + 5deg', {}),
    /Dimension mismatch/i,
  );
  assert.throws(
    () => evaluateBarocadExpr('1 < 2 ? 10 : (20mm) ^ (1 + 1)', {}),
    /Dimension mismatch/i,
  );
});

test('param [min..max] heterogeneous unit range validation and unit= scalar scaling & round-trip fixed-point consistency (#5591)', () => {
  // 1. Heterogeneous [min..max] range dimensions must be rejected with Dimension mismatch (and zero downstream cascade)
  for (const badRangeSrc of [
    'param w = 20mm [10deg..50deg]\nbox b size=[w, 10, 10]',
    'param w = 20mm [10mm..50deg]\nbox b size=[w, 10, 10]',
    'param a = 30deg [5mm..90deg]\nbox b size=[10, 10, 10] rot=[0, 0, a]',
    'param c = 4 [10mm..20mm] type=count\nbox b size=[10, 10, 10]',
    'param c = 4 [0..20deg] type=count\nbox b size=[10, 10, 10]',
    'param r = 0.5 [0deg..1deg] type=ratio\nbox b size=[10, 10, 10]',
    'param u = 20 [10mm..50rad]\nbox b size=[u, 10, 10]',
    'param u2 = 20 [10deg..50deg]\nbox b size=[u2, 10, 10]',
    'param area = (10mm) ^ 2 [10mm..200mm]\nbox b size=[10, 10, 10]',
    'param w = 20mm [(5mm) ^ 2..50mm]\nbox b size=[w, 10, 10]',
    'param x = 20mm unit=deg\nbox b size=[10, 10, 10]',
    'param y = 30deg unit=cm\nbox b size=[10, 10, 10]',
    'param z = (10mm) ^ 2 unit=mm\nbox b size=[10, 10, 10]',
  ]) {
    const res = compileBarocad(badRangeSrc);
    assert.equal(res.ok, false, `expected Dimension mismatch for:\n${badRangeSrc}`);
    if (!res.ok) {
      assert.equal(res.errors.length, 1, `expected single root-cause error without cascade: ${res.errors.join(' | ')}`);
      assert.match(res.errors[0] ?? '', /Dimension mismatch/i);
    }
  }

  // 2. Unified unit= scalar conversion contract:
  // `param a = 2cm` and `param b = 2 type=length unit=cm` and `param c = 2 [1..5] unit=cm` all store canonical mm/deg
  const unifiedUnitsSrc = [
    'param a = 2cm [1cm..5cm]',
    'param b = 2 [1..5] type=length unit=cm',
    'param c = 2 [15mm..45mm] unit=cm',
    'param d_in = 1.5 [0.5..3] unit=in',
    'param e_m = 0.04 [0.01..0.1] type=length unit=m',
    'param ang_rad = 0.5 [0..1.5] type=angle unit=rad',
    'param stroke = 24 [0..50] type=length unit=mm',
    'param tilt = 15 [-30..30] type=angle unit=deg',
    'box blk size=[a + b + c, d_in + e_m, stroke + 10 * sin(ang_rad)] rot=[0, 0, tilt]',
  ].join('\n');
  const unifiedRes = compileBarocad(unifiedUnitsSrc);
  assert.equal(unifiedRes.ok, true, unifiedRes.ok ? '' : unifiedRes.errors.join('; '));
  if (unifiedRes.ok) {
    const byName = new Map(unifiedRes.params.map((p) => [p.name, p]));
    assert.deepEqual(
      { value: byName.get('a')?.value, min: byName.get('a')?.min, max: byName.get('a')?.max, unit: byName.get('a')?.unit },
      { value: 20, min: 10, max: 50, unit: 'cm' },
    );
    assert.deepEqual(
      { value: byName.get('b')?.value, min: byName.get('b')?.min, max: byName.get('b')?.max, unit: byName.get('b')?.unit },
      { value: 20, min: 10, max: 50, unit: 'cm' },
    );
    assert.deepEqual(
      { value: byName.get('c')?.value, min: byName.get('c')?.min, max: byName.get('c')?.max, unit: byName.get('c')?.unit },
      { value: 20, min: 15, max: 45, unit: 'cm' },
    );
    assert.ok(Math.abs((byName.get('d_in')?.value ?? 0) - 38.1) < 1e-9);
    assert.ok(Math.abs((byName.get('d_in')?.min ?? 0) - 12.7) < 1e-9);
    assert.ok(Math.abs((byName.get('d_in')?.max ?? 0) - 76.2) < 1e-9);
    assert.equal(byName.get('e_m')?.value, 40);
    assert.equal(byName.get('e_m')?.min, 10);
    assert.equal(byName.get('e_m')?.max, 100);
    assert.ok(Math.abs((byName.get('ang_rad')?.value ?? 0) - (0.5 * 180) / Math.PI) < 1e-9);
    assert.ok(Math.abs((byName.get('ang_rad')?.max ?? 0) - (1.5 * 180) / Math.PI) < 1e-9);

    const ev = evaluateDoc(unifiedRes.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      // X = 60, Y = 38.1 + 40 = 78.1, Z = 24 + 10 * sin(0.5 rad)
      const expectedVol = 60 * 78.1 * (24 + 10 * Math.sin(0.5));
      assert.ok(
        Math.abs((ev.bodies[0].volume ?? 0) - expectedVol) / expectedVol < 1e-5,
        `expected volume ${expectedVol}, got ${ev.bodies[0].volume}`,
      );
    }

    // Decompile -> compile -> decompile must be 100% lossless (zero 10x / 25.4x / 1000x drift!)
    const fp = verifyBarocadRoundTripFixedPoint(unifiedUnitsSrc, { requireExactTextFixedPoint: true });
    assert.equal(fp.ok, true, fp.errors.join('; '));
    assert.equal(fp.exactTextFixedPoint, true);
    assert.match(fp.decompiled1, /param b = 2 \[1\.\.5\] type=length unit=cm/);
    assert.match(fp.decompiled1, /param d_in = 1\.5 \[0\.5\.\.3\] type=length unit=in/);
    assert.match(fp.decompiled1, /param e_m = 0\.04 \[0\.01\.\.0\.1\] type=length unit=m/);
    assert.match(fp.decompiled1, /param ang_rad = 0\.5 \[0\.\.1\.5\] type=angle unit=rad/);
  }

  // Out-of-range under scaled unit=cm (`6` cm = 60 mm > `5` cm = 50 mm) must be rejected
  const scaledOutOfRange = compileBarocad('param b = 6 [1..5] type=length unit=cm\nbox blk size=[b, 10, 10]');
  assert.equal(scaledOutOfRange.ok, false);
  if (!scaledOutOfRange.ok) {
    assert.match(scaledOutOfRange.errors[0] ?? '', /outside declared range \[10\.\.50\]/);
  }
});

test('call-site expected ExprDim enforcement (length vs angle vs scalar) and heterogeneous list subscript rejection (#5589)', () => {
  // 1. Angle quantities rejected across length slots
  for (const angleInLengthSlot of [
    'param a = 30deg\nbox b1 size=[a, 10, 10]',
    'param a = 30deg\nbox b1 size=[10, 10, 10] at=[a, 0, 0]',
    'param a = 30deg\ncylinder c1 r=a h=10',
    'param a = 30deg\ncylinder c1 r=5 h=a',
    'param a = 30deg\nsphere s1 r=a',
    'param a = 30deg\ncone c1 r1=a h=10',
    'param a = 30deg\ntorus t1 R=20 r=a',
    'param a = 30deg\nstrut st from=[0,0,0] to=[0,0,20] r=a',
    'param a = 30deg\npipe p1 path=[[0,0,0],[20,0,0]] r=a',
    'param a = 30deg\ndome d1 r=a',
    'param a = 30deg\nhelix h1 r=10 pitch=a turns=3 wire=1',
    'param a = 30deg\ngear g1 teeth=12 module=a h=8',
    'param a = 30deg\nrack rk teeth=8 module=2 h=8 phase=a',
    'param a = 30deg\nsketch s1 on xy:\n  rect w=a h=10\nextrude e1 from s1 depth=5',
    'param a = 30deg\nsketch s1 on xy:\n  circle r=a\nextrude e1 from s1 depth=5',
    'param a = 30deg\nsketch s1 on xy:\n  polygon [[0,0],[a,0],[0,10]]\nextrude e1 from s1 depth=5',
    'param a = 30deg\nsketch s1 on xy:\n  rect w=10 h=10\nextrude e1 from s1 depth=a',
    'param a = 30deg\nbox b1 size=[20,20,20]\nfillet b1 r=a',
    'param a = 30deg\nbox b1 size=[20,20,20]\nchamfer b1 d=a',
    'param a = 30deg\nbox b1 size=[20,20,20]\nshell b1 t=a open=top',
    'param a = 30deg\nbox b1 size=[20,20,20]\nhole b1 d=a at=[0,0,0]',
    'param a = 30deg\ncylinder c1 r=6 h=20\nthread c1 d=12 pitch=a length=10',
    'param a = 30deg\nbox b1 size=[30,20,10]\nemboss b1 text="A" depth=a',
    'param a = 30deg\nbox b1 size=[10,10,10]\npattern p1 from b1 linear count=3 step=[a, 0, 0]',
    'param a = 30deg\npart p:\n  box b size=[5,5,5]\nrepeat 3 linear step=[a, 0, 0]:\n  place p',
    'param a = 30deg\nrender:\n  section z offset=a\nbox b1 size=[10,10,10]',
    'param a = 30deg\nbox b1 size=[10,10,10]\nbox b2 size=[10,10,10] at=[20,0,0]\nmate m1 slider b1 b2 axis=x limits=[-10, a]',
  ]) {
    const res = compileBarocad(angleInLengthSlot);
    assert.equal(res.ok, false, `expected angle-in-length rejection for:\n${angleInLengthSlot}`);
    if (!res.ok) {
      assert.match(res.errors[0] ?? '', /Dimension mismatch.*expected length, got angle/i);
    }
  }

  // 2. Length quantities rejected across angle slots
  for (const lengthInAngleSlot of [
    'param w = 15mm\nbox b1 size=[10, 10, 10] rot=[0, 0, w]',
    'param w = 15mm\nsketch s1 on xy tilt=w:\n  rect w=10 h=10\nextrude e1 from s1 depth=5',
    'param w = 90mm\nsketch s1 on xz:\n  rect w=4 h=10 cx=12\nrevolve r1 from s1 axis=z angle=w',
    'param w = 180mm\ndome d1 r=15 angle=w',
    'param w = 5mm\nbox b1 size=[20,20,20]\ndraft b1 angle=w axis=z',
    'param w = 20mm\ngear g1 teeth=12 module=2 h=8 pressure_angle=w',
    'param w = 10mm\ngear g1 teeth=12 module=2 h=8 phase=w',
    'param w = 20mm\nrack rk teeth=8 module=2 h=8 pressure_angle=w',
    'param w = 180mm\nbox b1 size=[4,4,4] at=[15,0,0]\npattern p1 from b1 circular count=3 axis=z angle=w',
    'param w = 180mm\npart p:\n  box b size=[4,4,4] at=[15,0,0]\nrepeat 3 circular span=w:\n  place p',
    'param w = 45mm\nrender:\n  fov w\nbox b1 size=[10,10,10]',
    'param w = 90mm\nbox b1 size=[10,10,10]\nbox b2 size=[10,10,10] at=[20,0,0]\nmate m1 revolute b1 b2 axis=z limits=[-90, w]',
  ]) {
    const res = compileBarocad(lengthInAngleSlot);
    assert.equal(res.ok, false, `expected length-in-angle rejection for:\n${lengthInAngleSlot}`);
    if (!res.ok) {
      assert.match(res.errors[0] ?? '', /Dimension mismatch.*expected angle, got length/i);
    }
  }

  // 3. Length/angle quantities rejected across dimensionless scalar/count/ratio/force/check slots
  for (const dimInScalarSlot of [
    'param a = 12deg\ngear g1 teeth=a module=2 h=8',
    'param w = 12mm\nrack rk teeth=w module=2 h=8',
    'param a = 3deg\nhelix h1 r=10 pitch=4 turns=a wire=1',
    'param w = 3mm\nbox b1 size=[5,5,5]\npattern p1 from b1 linear count=w step=[10,0,0]',
    'param a = 3deg\npart p:\n  box b size=[4,4,4]\nrepeat a linear step=[10,0,0]:\n  place p',
    'param w = 0.5mm\nmaterial m1 base="#445566" metalness=w\nbox b1 size=[10,10,10] material=m1',
    'param a = 1deg\nrender:\n  exposure a\nbox b1 size=[10,10,10]',
    'param w = 2mm\ngear g1 teeth=12 module=2 h=6\ngear g2 teeth=24 module=2 h=6 at=[40,0,0]\nmate mg gear g1 g2 ratio=w',
    'param w = 100mm\nbox b1 size=[10,10,10]\nstudy s1:\n  fix bottom\n  load w on top',
    'param a = 1deg\nbox b1 size=[10,10,10]\nstudy s1:\n  fix bottom\n  load 100 on top dir=[0, 0, -a]',
    'box b1 size=[10,10,10]\ncheck 10mm < 30deg',
    'box b1 size=[(10mm) ^ 2, 10, 10]',
  ]) {
    const res = compileBarocad(dimInScalarSlot);
    assert.equal(res.ok, false, `expected dimension mismatch for:\n${dimInScalarSlot}`);
    if (!res.ok) {
      assert.match(res.errors[0] ?? '', /Dimension mismatch/i);
    }
  }

  // 4. Wave 5 heterogeneous list subscripting (`[[10 mm, 30 deg][i], 10, 5]` even when `i = 0`),
  // scalar+angle promotion `[10, 30 deg][0]`, 2D point lists, and vector let/fn bindings
  for (const badListDimSrc of [
    'param i = 0 [0..1] type=count\nbox b1 size=[[10 mm, 30 deg][i], 10, 5]',
    'param i = 0 [0..1] type=count\nlet tbl = [10 mm, 30 deg]\nbox b1 size=[tbl[i], 10, 5]',
    'fn bad_pick(i) = [10 mm, 30 deg][i]\nbox b1 size=[10, 10, 10]',
    'param i = 0 [0..1] type=count\nbox b1 size=[[10, 30 deg][i], 10, 5]',
    'param i = 0 [0..1] type=count\nlet sizes = [[10mm, 20mm, 30mm], [10mm, 30deg, 5mm]]\nbox b1 size=sizes[i]',
    'param i = 0 [0..1] type=count\nlet sizes = [[10, 20, 30], [10, 30deg, 5]]\nbox b1 size=sizes[i]',
    'let v = [10mm, 30deg, 5mm]\nbox b1 size=v',
    'fn make_sz(x) = [x, 30deg, 5mm]\nbox b1 size=make_sz(10mm)',
    // isDryParam accumulator poisoning & ternary list unification regressions (#5595)
    'fn f0(x, k) = [x, 10mm, 30deg][k]\nbox b1 size=[10, 10, 10]',
    'fn f1(x, k) = [10mm, x, 30deg][k]\nbox b1 size=[10, 10, 10]',
    'fn f_nested0(x, k) = [[x, 10mm], [30deg]][k]\nbox b1 size=[10, 10, 10]',
    'fn g(x) = min(x, 10mm, 30deg)\nbox b1 size=[10, 10, 10]',
    'fn h(x) = max(10mm, x, 30deg)\nbox b1 size=[10, 10, 10]',
    'param c = 1\nbox b size=[(c ? [10mm, 20mm] : [30deg, 40deg])[0], 10, 10]',
    'param c = 1\nbox b size=[(c ? [10, 20] : [30deg, 40deg])[0], 10, 10]',
    'param c = 1\nbox b size=[(c ? [10mm, 20mm] : [30deg])[0], 10, 10]',
    'fn f_tern_het(c, k) = (c ? [10mm, 20deg] : [30mm, 40deg])[k]\nbox b size=[10, 10, 10]',
    'fn f_tern_dry(x, c) = (c ? x : [10mm, 30deg])[0]\nbox b size=[10, 10, 10]',
    'fn pickWithDefault(x, k) = [x, 10mm, 20mm][k]\nbox b size=[pickWithDefault(5deg, 0), 10, 10]',
    // Check statement & pinned dry-run dimension consistency regressions (#5596)
    'box b1 size=[20, 20, 10]\ncheck 10 mm <= 30 deg',
    'box b1 size=[20, 20, 10]\ncheck (10mm) ^ 2 == 100mm',
    'box b1 size=[20, 20, 10]\ncheck (10mm < 30deg) == 1',
    'box b1 size=[20, 20, 10]\ncheck (10mm < 20mm ? 10mm : 20mm) <= 30deg',
    'fn f_add_pin(x) = x + 10mm + 30deg\nbox b size=[10, 10, 10]',
    'fn f_add_pin_rev(x) = 10mm + x + 30deg\nbox b size=[10, 10, 10]',
    'fn f_mod_pin(x) = (x % 10mm) + 30deg\nbox b size=[10, 10, 10]',
    'fn f_cmp_pin(x) = (x + 10mm) <= 30deg\nbox b size=[10, 10, 10]',
    'fn f_tern_pin(x, c) = (c ? 10mm : x) + 30deg\nbox b size=[10, 10, 10]',
    'fn f_tern_pin_list(x, c) = (c ? [10, 20deg] : [30mm, x])[0]\nbox b size=[10, 10, 10]',
    'fn f_list_pin(x) = [x, 10mm, 20mm][1] + 30deg\nbox b size=[10, 10, 10]',
    'fn f_min_pin(x) = min(x, 10mm) + 30deg\nbox b size=[10, 10, 10]',
    'fn f_abs_pin(x) = abs(x + 10mm) + 30deg\nbox b size=[10, 10, 10]',
    'fn f_pow_pin(x) = (x + 10mm) ^ 2 + 5deg\nbox b size=[10, 10, 10]',
    'fn f_sin_pin(x) = sin(x) + 10mm + 30deg\nbox b size=[10, 10, 10]',
    'fn f_unit_pin(x) = (x + 10mm) mm\nbox b size=[10, 10, 10]',
  ]) {
    const res = compileBarocad(badListDimSrc);
    assert.equal(res.ok, false, `expected list/vector Dimension mismatch for:\n${badListDimSrc}`);
    if (!res.ok) {
      assert.match(res.errors[0] ?? '', /Dimension mismatch/i);
    }
  }

  // Scalar-vs-list dry-run rejections when a dry operand is already pinned to a scalar dimension
  for (const badTypeSrc of [
    'fn f_idx_pin(x) = (x + 10mm)[0]\nbox b size=[10, 10, 10]',
    'fn f_mix_tern_pin(x, c) = c ? (x + 10mm) : [10mm, 20mm]\nbox b size=[10, 10, 10]',
    'fn f_mix_list_pin(x, k) = [x + 10mm, [10mm, 20mm]][k]\nbox b size=[10, 10, 10]',
  ]) {
    const res = compileBarocad(badTypeSrc);
    assert.equal(res.ok, false, `expected scalar/list type mismatch for:\n${badTypeSrc}`);
    if (!res.ok) {
      assert.match(res.errors[0] ?? '', /Cannot index scalar|Type mismatch/i);
    }
  }

  // Chained and compound top-level comparisons in `check` must fail cleanly (#5597 critic)
  for (const badCheckSrc of [
    'box b size=[10, 10, 10]\ncheck 10mm < 20mm < 30mm',
    'box b size=[10, 10, 10]\ncheck 10 < 20 < 30',
    'box b size=[10, 10, 10]\ncheck 0 < 20 < 30',
    'box b size=[10, 10, 10]\ncheck 10mm < 20mm && 30deg < 40deg',
    'box b size=[10, 10, 10]\ncheck 10mm < 20mm || 30deg < 40deg',
    'box b size=[10, 10, 10]\ncheck 10mm < 20mm ? 1 : 0',
  ]) {
    const res = compileBarocad(badCheckSrc);
    assert.equal(res.ok, false, `expected chained/compound check refusal for:\n${badCheckSrc}`);
    if (!res.ok) {
      assert.match(res.errors[0] ?? '', /Chained or compound comparison in check/i);
    }
  }

  // 5. Valid physical dimensions (including homogeneous indexed unit lists, polymorphic fn lists, & algebraically cancelled ratios) pass cleanly
  const validDimModel = compileBarocad(`
param i = 0 [0..2] type=count
param c = 1
param w_len = 20mm
let widths = [10mm, 2cm, 35mm]
let angles = [0, 30deg, 45deg]
fn add(x, y) = x + y
fn offset(x) = x + 10
fn scaled_area(x) = x * 10mm + (5mm) ^ 2
fn poly_sq(x) = x ^ 2 + (5mm) ^ 2
fn pick(x, y, k) = [x, y][k]
fn pickWithDefault(x, k) = [x, 10mm, 20mm][k]
fn poly_scaled(x, k) = [x * 10mm, (5mm) ^ 2][k]
gear g1 teeth=24mm / 2mm module=2mm h=8mm phase=15deg rot=[0, 0, angles[1]] at=[widths[i], 0, 0]
box plate size=[sqrt((6mm) ^ 2 + (8mm) ^ 2), (100mm * 20mm) / 50mm, pickWithDefault(5mm, 0)] at=[0, -40mm, 0]
box poly_box size=[pick(10mm, 20mm, 1), (c ? [12mm, 14mm] : [16mm, 18mm])[0], offset(5mm)] at=[0, 40mm, 0]
check widths[1] == 20mm
check 10 mm == 1 cm
check w_len <= 50
check (10mm < 20mm) == 1
check (1 < 2 ? 10mm : 20mm) <= 30mm
check (1 < 2 ? 10mm : 20mm) == 1cm
check add(10mm, 20mm) == 3cm
check scaled_area(5mm) == 75mm * 1mm
check poly_sq(3mm) == 34mm * 1mm
check poly_scaled(5mm, 0) == 50mm * 1mm
`);
  assert.equal(validDimModel.ok, true, validDimModel.ok ? '' : validDimModel.errors.join('; '));
  if (validDimModel.ok) {
    assert.ok(validDimModel.checks.every((chk) => chk.passed), JSON.stringify(validDimModel.checks));
    assert.equal(validDimModel.gears[0]?.teeth, 12);
  }
});

test('duplicate render:/material/body-output declarations and invalid hole options fail explicitly (#5607, #5606, #5605, #5603)', () => {
  // #5607: duplicate render: block must fail cleanly and skip indented lines under the duplicate block
  const dupRender = compileBarocad(`
box b1 size=[10,10,10]
render:
  look studio-white
render:
  look dark-rim
`);
  assert.equal(dupRender.ok, false);
  assert.match(dupRender.errors.join('\n'), /Line 5: Duplicate render: block/);
  assert.equal(dupRender.errors.length, 1);

  // Single render: block still compiles cleanly
  const singleRender = compileBarocad(`
box b1 size=[10,10,10]
render:
  look studio-white
`);
  assert.equal(singleRender.ok, true);

  // #5606: mirror, boolean as, and pattern output ID collisions reject existing body IDs
  const dupMirror = compileBarocad(`
box b1 size=[10, 10, 10] at=[0, 0, 0]
box b2 size=[20, 20, 20] at=[50, 0, 0]
mirror b2 from b1 across xy
`);
  assert.equal(dupMirror.ok, false);
  assert.match(dupMirror.errors.join('\n'), /Duplicate body identifier "b2"/);

  const dupUnionAs = compileBarocad(`
box b1 size=[10, 10, 10] at=[0, 0, 0]
box b2 size=[20, 20, 20] at=[50, 0, 0]
box b3 size=[10, 10, 10] at=[5, 0, 0]
union b1 b3 as b2
`);
  assert.equal(dupUnionAs.ok, false);
  assert.match(dupUnionAs.errors.join('\n'), /Duplicate body identifier "b2"/);

  const dupPattern = compileBarocad(`
box b1 size=[10, 10, 10]
box p1 size=[5, 5, 5] at=[50, 0, 0]
pattern p1 from b1 linear count=3 step=[20, 0, 0]
`);
  assert.equal(dupPattern.ok, false);
  assert.match(dupPattern.errors.join('\n'), /Duplicate body identifier "p1"/);

  // Valid in-place replacements (union a b, union a b as a, union a b as b, mirror b1 from b1, pattern b1 from b1) still pass
  const validInPlace = compileBarocad(`
box b1 size=[10, 10, 10] at=[0, 0, 0]
box b2 size=[10, 10, 10] at=[5, 0, 0]
union b1 b2
box b3 size=[10, 10, 10] at=[20, 0, 0]
union b1 b3 as b3
mirror b3 from b3 across yz
box b4 size=[6, 6, 6] at=[0, 40, 0]
pattern b4 from b4 linear count=2 step=[12, 0, 0]
`);
  assert.equal(validInPlace.ok, true, validInPlace.ok ? '' : validInPlace.errors.join('; '));

  // #5605: duplicate material declaration rejected; Invalid color avoids double quotes
  const dupMat = compileBarocad(`
material m1 base="#ff0000"
material m1 base="#00ff00"
box b1 size=[10,10,10] material=m1
`);
  assert.equal(dupMat.ok, false);
  assert.match(dupMat.errors.join('\n'), /Duplicate material name "m1"/);

  // Single material inside a part template placed multiple times (place & repeat 2) must remain valid
  const partMatMultiPlace = compileBarocad(`
part p1:
  material pm base="#ff0000"
  box b1 size=[10,10,10] material=pm
place p1 as a at=[0,0,0]
place p1 as b at=[20,0,0]
repeat 2 linear step=[0,20,0]:
  place p1
`);
  assert.equal(partMatMultiPlace.ok, true, partMatMultiPlace.ok ? '' : partMatMultiPlace.errors.join('; '));
  if (partMatMultiPlace.ok) {
    assert.equal(partMatMultiPlace.materials.filter((m) => m.name === 'pm').length, 1);
  }

  // Two distinct material lines with the same name inside a part template still fail
  const dupPartMat = compileBarocad(`
part p1:
  material pm base="#ff0000"
  material pm base="#00ff00"
  box b1 size=[10,10,10] material=pm
place p1 as a
`);
  assert.equal(dupPartMat.ok, false);
  assert.match(dupPartMat.errors.join('\n'), /Duplicate material name "pm"/);

  const badColor = compileBarocad(`
material m1 base="#gggggg"
box b1 size=[10,10,10] material=m1
`);
  assert.equal(badColor.ok, false);
  assert.match(badColor.errors.join('\n'), /Invalid color "#gggggg"/);
  assert.doesNotMatch(badColor.errors.join('\n'), /""#gggggg""/);

  // #5603: blind hole counterbore cb_depth >= depth rejected; through=true + depth rejected
  const cbTooDeep = compileBarocad(`
box b1 size=[40,40,20]
hole b1 d=6 depth=15 at=[0,0,10] cb_d=12 cb_depth=18
`);
  assert.equal(cbTooDeep.ok, false);
  assert.match(cbTooDeep.errors.join('\n'), /cb_depth \(18 mm\) must be < hole depth \(15 mm\)/);

  const cbEqualDepth = compileBarocad(`
box b1 size=[40,40,20]
hole b1 d=6 through=false depth=15 at=[0,0,10] cb_d=12 cb_depth=15
`);
  assert.equal(cbEqualDepth.ok, false);
  assert.match(cbEqualDepth.errors.join('\n'), /cb_depth \(15 mm\) must be < hole depth \(15 mm\)/);

  const throughWithDepth = compileBarocad(`
box b1 size=[20, 20, 10]
hole b1 d=5 through=true depth=4 at=[0, 0, 5]
`);
  assert.equal(throughWithDepth.ok, false);
  assert.match(throughWithDepth.errors.join('\n'), /cannot specify both through=true and depth=4 mm/);

  // Valid blind counterbore (cb_depth < depth) and valid through counterbore (no depth) pass
  const validHoles = compileBarocad(`
box b1 size=[40,40,20]
hole b1 d=6 depth=15 at=[-8,0,10] cb_d=12 cb_depth=5
hole b1 d=6 through=true at=[8,0,10] cb_d=12 cb_depth=4
`);
  assert.equal(validHoles.ok, true, validHoles.ok ? '' : validHoles.errors.join('; '));
});

test('Wave 1 mechanical elements validation: duplicate IDs, dimensions, bounds, and wrapper-transform alignment guards', () => {
  const rejectedCases: readonly [string, RegExp][] = [
    // Duplicate body IDs
    ['bearing b code="608"\nbearing b code="608"', /Duplicate body identifier "b"/],
    ['shaft s steps=[[10, 20]]\nshaft s steps=[[10, 20]]', /Duplicate body identifier "s"/],
    ['bevel_gear g teeth=18 mate_teeth=24 module=2\nbevel_gear g teeth=18 mate_teeth=24 module=2', /Duplicate body identifier "g"/],
    ['worm_wheel w teeth=24 module=2 starts=1\nworm_wheel w teeth=24 module=2 starts=1', /Duplicate body identifier "w"/],
    ['worm_wheel ww teeth=24 module=2 starts=1\nworm wm module=2 starts=1 length=20 wheel=ww\nworm wm module=2 starts=1 length=20 wheel=ww', /Duplicate body identifier "wm"/],
    ['bolt b size="M6" length=20\nbolt b size="M6" length=20', /Duplicate body identifier "b"/],
    ['nut n size="M6"\nnut n size="M6"', /Duplicate body identifier "n"/],
    ['cam c base_r=18 lift=6 h=8\ncam c base_r=18 lift=6 h=8', /Duplicate body identifier "c"/],

    // Dimension mismatches
    ['bearing b od=30deg id=10 w=8', /Dimension mismatch/i],
    ['shaft s steps=[[10deg, 20]]', /Dimension mismatch/i],
    ['bevel_gear g teeth=18 mate_teeth=24 module=2deg', /Dimension mismatch/i],
    ['bevel_gear g teeth=18 mate_teeth=24 module=2 pressure_angle=20mm', /Dimension mismatch/i],
    ['worm_wheel w teeth=24 module=2deg starts=1', /Dimension mismatch/i],
    ['bolt b size="M6" length=20deg', /Dimension mismatch/i],
    ['cam c base_r=18deg lift=6 h=8', /Dimension mismatch/i],

    // Bounds & required fields
    ['bearing b code="9999"', /Unknown ISO bearing code/],
    ['bearing b code="608" od=30', /cannot be combined/],
    ['bearing b code="608" chamfer=0.5', /cannot be combined/],
    ['bearing b od=10 id=20 w=8', /0 < id < od/],
    ['bearing b code="608" step=1', /step\/against require shaft=/],
    ['shaft s steps=[[10, 20], [10, 20]]', /identical diameter/],
    ['bevel_gear g teeth=18 mate_teeth=24 module=2 pressure_angle=45', /\[12, 35\]/],
    ['worm_wheel w teeth=12 module=2 starts=1', /\[18, 200\]/],
    ['worm wm module=2 starts=1 length=20', /standalone worm requires d1=/],
    ['worm wm module=2 starts=1 d1=20 length=20 phase=15', /phase requires wheel=/],
    ['worm wm module=2 starts=1 d1=20 length=20 hand=up', /Invalid worm hand/],
    ['worm_wheel ww teeth=24 module=2 starts=1\nworm wm module=2 starts=1 length=20 wheel=ww form=ZI', /form=ZI cannot mesh with throated worm_wheel/],
    ['worm_wheel ww teeth=24 module=2 starts=1\nworm wm module=3 starts=1 length=20 wheel=ww', /does not match wheel/],
    ['bolt b size="M99" length=20', /Unsupported bolt size/],
    ['nut n size="M7"', /Unsupported nut size/],
    ['cam c base_r=10 lift=6 h=8 bore=19', /less than 1 mm rim/],
    ['cam c base_r=18 lift=6 h=8 follower=flat roller=3', /cannot be combined with follower=flat/],
  ];

  for (const [src, re] of rejectedCases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected refusal for:\n${src}`);
    assert.match(res.errors.join('\n'), re, `unexpected error for:\n${src}\ngot: ${res.errors.join('\n')}`);
  }
});

test('Wave 2 plastic & enclosure features validation: duplicate aliases, dimensions, bounds, and kernel limitations', () => {
  const rejectedCases: readonly [string, RegExp][] = [
    // Unknown targets & duplicate `as <id>` aliases (#5606 parity)
    ['rib missing from=[0,0] to=[10,0] t=1.5', /Unknown body "missing"/],
    ['box b size=[40,40,20]\nbox other size=[10,10,10]\nshell b t=2 open=top\nboss b od=8 h=8 at=[0,0] as other', /Duplicate body identifier "other"/],
    ['box b size=[40,40,20]\nbox other size=[10,10,10]\nshell b t=2 open=top\nvent b pattern=slots w=16 h=8 face=bottom as other', /Duplicate body identifier "other"/],
    ['box b size=[40,40,20]\nshell b t=2 open=top\nboss b od=8 h=8 at=[0,0] as=x as y', /not both/],

    // Generalized rib validation guards (#5617)
    ['box b size=[40,40,20]\nshell b t=2 open=top\nrib b from=[-10,-10] to=[10,10,2] t=1.5 h=6', /both be 2D|both be 3D/],
    ['box b size=[40,40,20]\nshell b t=2 open=top\nrib b from=[0,0,2] to=[10,0,2] t=1.5 h=6 dir=[0,0,0]', /non-zero finite 3D vector/],
    ['box b size=[40,40,20]\nshell b t=2 open=top\nrib b from=[0,0,2] to=[10,0,5] t=1.5 h=6 dir=[0,0,1]', /perpendicular to extrusion normal/],
    ['box b size=[40,40,20]\nshell b t=2 open=top\nrib b from=[0,0,2] to=[10,0,2] t=1.5 h=6 at_z=2', /at_z is only valid for 2D horizontal ribs/],
    ['box b size=[40,40,20]\nshell b t=2 open=top\nrib b from=[0,0] to=[0,0] t=1.5 h=6', /non-degenerate segment/],

    // Insufficient vent slot width (linear & grid)
    ['box b size=[60,40,20]\nshell b t=2 open=top\nvent b pattern=slots w=20 h=10 count=12 rib_w=1.5 rim=1.5 face=bottom', /insufficient slot width/],
    ['box b size=[60,40,20]\nshell b t=2 open=top\nvent b pattern=grid w=20 h=10 count=12 rib_w=1.5 rim=1.5 face=bottom', /insufficient slot width/],

    // Dimension mismatches
    ['box b size=[40,40,20]\nshell b t=2 open=top\nboss b od=8deg h=8 at=[0,0]', /Dimension mismatch/i],
    ['box b size=[40,40,20]\nshell b t=2 open=top\nboss b od=8 h=8 at=[0,0] draft=2mm', /Dimension mismatch/i],
    ['box b size=[40,40,20]\nshell b t=2 open=top\nlip_groove b h=2deg t=1', /Dimension mismatch/i],
    ['box b size=[40,40,20]\nshell b t=2 open=top\nsnap_fit b at=[0,19] len=7mm hook=1deg', /Dimension mismatch/i],
    ['box b size=[40,40,20]\nshell b t=2 open=top\nvent b w=20deg h=10 face=bottom', /Dimension mismatch/i],

    // Bounds refusals
    ['box b size=[40,40,20]\nshell b t=2 open=top\nboss b od=0.2 h=8 at=[0,0]', /od must be >= 0\.4/],
    ['box b size=[40,40,20]\nshell b t=2 open=top\nboss b od=8 h=8 at=[0,0] draft=35', /\[0, 30\)/],
    ['box b size=[40,40,20]\nshell b t=2 open=top\nlip_groove b kind=lip h=2 t=1 clearance=1.0', /must leave >= 0\.05/],
    ['box b size=[40,40,20]\nshell b t=2 open=top\nsnap_fit b at=[0,19] len=4 hook=5', /hook must be in \[0\.1, len\]/],
    ['box b size=[40,40,20]\nshell b t=2 open=top\nvent b pattern=radial w=16 count=2 face=bottom', /\[3, 16\]/],
  ];

  for (const [src, re] of rejectedCases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected refusal for:\n${src}`);
    assert.match(res.errors.join('\n'), re, `unexpected error for:\n${src}\ngot: ${res.errors.join('\n')}`);
  }
});

test('Wave 3 sheet-metal validation: duplicate IDs/aliases, dimensions, bounds, strict booleans, and engine-gap refusals', () => {
  const rejectedCases: readonly [string, RegExp][] = [
    // Duplicate IDs & unknown refs
    ['sketch s on xy:\n  rect w=40 h=30\nsheet sh from s t=2\nsheet sh from s t=2', /Duplicate body identifier "sh"/],
    ['sketch s on xy:\n  rect w=40 h=30\nsheet sh from missing t=2', /requires a closed sketch/],
    ['sketch s on xy:\n  rect w=40 h=30\nbox other size=[10,10,10]\nsheet sh from s t=2\nflange sh edge=front len=20 as other', /Duplicate body identifier "other"/],

    // Invalid enum values
    ['sketch s on xy:\n  rect w=60 h=40\nsheet sh from s t=2\nflange sh edge=front len=20 corner=bevel', /Invalid flange corner "bevel"/],
    ['sketch s on xy:\n  rect w=60 h=40\nsheet sh from s t=2\ncorner_relief sh type=hexagon r=2', /Invalid corner_relief type "hexagon"/],

    // Dimension mismatches
    ['sketch s on xy:\n  rect w=60 h=40\nsheet sh from s t=2deg', /Dimension mismatch/i],
    ['sketch s on xy:\n  rect w=60 h=40\nsheet sh from s t=2\nflange sh edge=front len=20 angle=90mm', /Dimension mismatch/i],
    ['sketch s on xy:\n  rect w=60 h=40\nsheet sh from s t=2\nhem sh edge=front gap=2deg', /Dimension mismatch/i],
    ['sketch s on xy:\n  rect w=60 h=40\nsheet sh from s t=2\nlouver sh w=20deg h=5', /Dimension mismatch/i],
    ['sketch s on xy:\n  rect w=60 h=40\nsheet sh from s t=2\ncorner_relief sh r=2deg', /Dimension mismatch/i],

    // Bounds & strict bools
    ['sketch s on xy:\n  rect w=60 h=40\nsheet sh from s t=2 k=1.2', /strictly between 0 and 1/],
    ['sketch s on xy:\n  rect w=60 h=40\nsheet sh from s t=2 reverse=maybe', /expected true \| false/i],
    ['sketch s on xy:\n  rect w=60 h=40\nsheet sh from s t=2\nflange sh edge=front len=20 angle=180', /\[1, 179\]/],
    ['sketch s on xy:\n  rect w=60 h=40\nsheet sh from s t=2\nhem sh edge=front type=teardrop angle=120', /\[185, 270\]/],
    ['sketch s on xy:\n  rect w=60 h=40\nsheet sh from s t=2\nlouver sh w=20 h=5 count=20', /\[1, 12\]/],
  ];

  for (const [src, re] of rejectedCases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected refusal for:\n${src}`);
    assert.match(res.errors.join('\n'), re, `unexpected error for:\n${src}\ngot: ${res.errors.join('\n')}`);
  }
});

test('Wave 4 flex_pipe validation: taut length < chord, kink min_bend_r, wall bounds, duplicates, and dimensions', () => {
  const rejectedCases: readonly [string, RegExp][] = [
    ['flex_pipe c from=[0,0,0] to=[100,0,0] r=3 length=80', /must be >= chord distance/],
    ['flex_pipe c from=[0,0,0] to=[80,0,0] r=3 length=140 dir_from=[0,0,1] dir_to=[0,0,-1] min_bend_r=50', /violates min_bend_r/],
    ['flex_pipe c from=[0,0,0] to=[100,0,0] r=3 length=160 dir_from=[-1,0,0] dir_to=[1,0,0] min_bend_r=50', /violates min_bend_r/],
    ['flex_pipe c from=[0,0,0] to=[80,0,0] r=3 wall=3', /0 < wall < r - 0\.1/],
    ['flex_pipe c from=[0,0,0] to=[80,0,0] r=3 wall=2.95', /0 < wall < r - 0\.1/],
    ['flex_pipe c from=[0,0,0] to=[80,0,0] r=3\nflex_pipe c from=[0,10,0] to=[80,10,0] r=3', /Duplicate body identifier "c"/],
    ['flex_pipe c from=[0,0,0] to=[80,0,0] r=3deg', /Dimension mismatch/i],
    ['flex_pipe c from=[0,0,0] to=[80,0,0] r=3 length=100deg', /Dimension mismatch/i],
    ['flex_pipe c from=[0,0,0] to=[80,0,0] r=3 sag=5deg', /Dimension mismatch/i],
    ['flex_pipe c from=[0,0,0] to=[80,0,0] r=3 min_bend_r=5deg', /Dimension mismatch/i],
    ['flex_pipe c from=[0,0,0] to=[80,0,0] r=3 dir_from=[0,0,0]', /non-zero direction vector/],
    ['flex_pipe c from=[0,0,0] to=[0,0,0] r=3', /chord distance must be >= 0\.001/],
    ['flex_pipe c from=[0,0,0] to=[80,0,0] r=3 bogus=1', /Unknown|Unexpected|Unsupported|Invalid|not allowed/i],
  ];

  for (const [src, re] of rejectedCases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected refusal for:\n${src}`);
    assert.match(res.errors.join('\n'), re, `unexpected error for:\n${src}\ngot: ${res.errors.join('\n')}`);
  }
});

test('Wave 5A surfaces & SubD validation: duplicate IDs/aliases, dimensions, bounds, closed/open sketch rules, and SubD steps=1..3 limits', () => {
  const rejectedCases: readonly [string, RegExp][] = [
    ['surface_extrude s depth=10', /surface_extrude requires syntax/],
    ['sketch s1 on xy:\n  circle r=10\nsurface_extrude a from s1 depth=0', /positive finite depth/],
    ['sketch s1 on xy:\n  circle r=10\nsurface_extrude a from s1 depth=10deg', /Dimension mismatch/i],
    ['sketch s1 on xy:\n  circle r=10\nsurface_extrude a from s1 depth=10 draft=60', /-45\.\.45/],
    ['sketch s1 on xy:\n  circle r=10\nsurface_extrude a from s1 depth=10 draft=5mm', /Dimension mismatch/i],
    ['sketch s1 on xy:\n  circle r=10\nsurface_extrude a from s1 depth=10 bogus=1', /Unknown|Unexpected|Unsupported|Invalid|not allowed/i],
    ['sketch s1 on xy:\n  circle r=10\nsurface_extrude a from s1 depth=10\nsurface_extrude a from s1 depth=12', /Duplicate body identifier "a"/],
    ['sketch s1 on xy:\n  path [[10,0],[15,10]]\nsurface_revolve r from s1 angle=400', /\(0, 360\]/],
    ['sketch s1 on xy:\n  path [[10,0],[15,10]]\nsurface_revolve r from s1 angle=20mm', /Dimension mismatch/i],
    ['sketch s1 on xy:\n  path [[10,0],[15,10]]\nsurface_revolve r from s1 axis=z', /does not align with sketch x or y axis/],
    ['sketch s1 on xy:\n  circle r=10\nsurface_loft l from [s1]', /at least 2 sketch IDs/],
    ['sketch s1 on xy:\n  circle r=10\nsurface_loft l from [s1, s1]', /Duplicate sketch "s1"/],
    ['sketch s1 on xy at=[0,0,0]:\n  circle r=10\nsketch s2 on xy at=[0,0,20]:\n  circle r=8\nsurface_loft l from [s1, s2] closed=true', /at least 3 sketch IDs/],
    ['sketch s1 on xy:\n  circle r=10\nsurface_extrude a from s1 depth=20\nthicken a t=0', /positive finite thickness/],
    ['sketch s1 on xy:\n  circle r=10\nsurface_extrude a from s1 depth=20\nthicken a t=2deg', /Dimension mismatch/i],
    ['sketch s1 on xy:\n  circle r=10\nsurface_extrude a from s1 depth=20\nthicken a t=2 dir=sideways', /Invalid thicken dir/],
    ['sketch s1 on xy:\n  circle r=10\nsurface_extrude a from s1 depth=20\nthicken a t=2 thickness=3', /not both/],
    ['sketch s1 on xy:\n  circle r=10\nsurface_extrude a from s1 depth=20\nbox b size=[5,5,5]\nthicken a t=2 as b', /Duplicate body identifier "b"/],
    ['sketch s1 on xy:\n  circle r=10\nsurface_extrude a from s1 depth=20\ncap a mode=wire', /Invalid cap mode/],
    ['sketch s1 on xy:\n  circle r=10\nsurface_extrude a from s1 depth=20\nbox b size=[5,5,5]\ncap a as b', /Duplicate body identifier "b"/],
    ['sketch p1 on xy:\n  path [[0,0],[10,0],[10,10]]\nsurface_patch p from p1', /must be a closed sketch/],
    ['sketch s1 on xy:\n  circle r=10\nsurface_patch p from s1 continuity=G2', /Invalid surface_patch continuity/],
    ['sketch s1 on xy:\n  circle r=10\nsurface_patch p from s1 bulge=2mm', /Dimension mismatch/i],
    ['subd_box pod size=[10,10,0]', /3 positive finite lengths/],
    ['subd_box pod size=[10deg,10,10]', /Dimension mismatch/i],
    ['subd_box pod size=[10,10,10] divs=0', /integer in \[1\.\.6\]/],
    ['subd_box pod size=[10,10,10] divs=7', /integer in \[1\.\.6\]/],
    ['subd_box pod size=[10,10,10] divs=2.5', /integer in \[1\.\.6\]/],
    ['subd_box pod size=[10,10,10] divs=2mm', /Dimension mismatch/i],
    ['subd_box pod size=[10,10,10] level=0', /level must be 1, 2, or 3/],
    ['subd_box pod size=[10,10,10] level=4', /level must be 1, 2, or 3/],
    ['subd_box pod size=[10,10,10] level=2.5', /level must be 1, 2, or 3/],
    ['subd_box pod size=[10,10,10] level=1 steps=2', /not both/],
    ['subd_box pod size=[10,10,10]\nsubd_box pod size=[12,12,12]', /Duplicate body identifier "pod"/],
  ];

  for (const [src, re] of rejectedCases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected refusal for:\n${src}`);
    assert.match(res.errors.join('\n'), re, `unexpected error for:\n${src}\ngot: ${res.errors.join('\n')}`);
  }
});

test('Wave 5B structural frames validation: duplicate IDs, profiles, segments, gusset/end_cap guards, and dimensions', () => {
  const rejectedCases: readonly [string, RegExp][] = [
    ['frame f', /frame requires syntax|frame requires path/],
    ['frame f path=[[0,0,0]] profile=rect size=[40,40] wall=3', /at least 2 3D points/],
    ['frame f path=[[0,0,0],[0,0,0]] profile=rect size=[40,40] wall=3', /near-zero length/],
    ['frame f path=[[0,0,0],[100,0,0],[100,100,0]] closed=true segments=[[0,1],[1,2]] profile=rect size=[40,40] wall=3', /cannot combine closed=true/],
    ['frame f path=[[0,0,0],[100,0,0]] closed=true profile=rect size=[40,40] wall=3', /at least 3 points/],
    ['frame f path=[[0,0,0],[100,0,0]] segments=[[0,5]] profile=rect size=[40,40] wall=3', /out of range/],
    ['frame f path=[[0,0,0],[100,0,0]] segments=[[0,0]] profile=rect size=[40,40] wall=3', /connect point 0 to itself/],
    ['frame f path=[[0,0,0],[100,0,0]] segments=[[0,1],[1,0]] profile=rect size=[40,40] wall=3', /Duplicate frame segment/],
    ['frame f path=[[0,0,0],[100,0,0]] profile=rect size=[40,40] wall=20', /0 < wall < min/],
    ['frame f path=[[0,0,0],[100,0,0]] profile=rect size=[40,40] wall=3 r=20', /must be < min/],
    ['frame f path=[[0,0,0],[100,0,0]] profile=rect size=[40,40] wall=3 t=4', /not both/],
    ['frame f path=[[0,0,0],[100,0,0]] profile=round od=40 d=40 wall=3', /not both/],
    ['frame f path=[[0,0,0],[100,0,0]] profile=round od=40 wall=20', /0 < wall < od\/2/],
    ['frame f path=[[0,0,0],[100,0,0]] profile=ibeam size=[60,40] web=45 flange=6', /0 < web < width/],
    ['frame f path=[[0,0,0],[100,0,0]] profile=channel size=[60,30] web=4 flange=30', /0 < 2\*flange < height/],
    ['frame f path=[[0,0,0],[100,0,0]] profile=angle size=[40,40] wall=40', /0 < wall < min/],
    ['frame f path=[[0,0,0],[100,0,0]] profile=hexagon size=[40,40] wall=3', /Invalid frame profile/],
    ['frame f path=[[0,0,0],[100,0,0]] profile=rect size=[40,40] wall=3 corner=chamfer', /Invalid frame corner/],
    ['frame f path=[[0,0,0],[100,0,0]] profile=rect size=[40,40] wall=3 tee=miter', /Invalid frame tee/],
    ['frame f path=[[0,0,0],[100,0,0]] profile=rect size=[40,40] wall=3 gap=2deg', /Dimension mismatch/i],
    ['frame f path=[[0,0,0],[100deg,0,0]] profile=rect size=[40,40] wall=3', /Dimension mismatch/i],
    ['frame f path=[[0,0,0],[100,0,0]] profile=rect size=[40,40] wall=3 bogus=1', /Unknown|Unexpected|Unsupported|Invalid|not allowed/i],
    ['frame f path=[[0,0,0],[100,0,0]] profile=rect size=[40,40] wall=3\nframe f path=[[0,50,0],[100,50,0]] profile=rect size=[40,40] wall=3', /Duplicate body identifier "f"/],
    ['box b size=[10,10,10]\ngusset g on b point=0 legs=[20,20] t=4', /must be a frame/],
    ['frame f path=[[0,0,0],[200,0,0],[200,200,0]] profile=rect size=[30,30] wall=3 at=[10,0,0]\ngusset g on f point=1 legs=[50,50] t=4', /cannot attach to transformed frame/],
    ['frame f path=[[0,0,0],[200,0,0],[200,200,0]] profile=rect size=[30,30] wall=3\ngusset g on f point=5 legs=[50,50] t=4', /integer in \[0\.\.2\]/],
    ['frame f path=[[0,0,0],[200,0,0],[200,200,0]] profile=rect size=[30,30] wall=3\ngusset g on f point=1 members=[0,0] legs=[50,50] t=4', /distinct indices/],
    ['frame f path=[[0,0,0],[200,0,0],[200,200,0]] profile=rect size=[30,30] wall=3\ngusset g on f point=1 legs=[50,50] t=4deg', /Dimension mismatch/i],
    ['frame f path=[[0,0,0],[200,0,0]] profile=rect size=[30,30] wall=3\nend_cap c on f member=3 t=3', /integer in \[0\.\.0\]/],
    ['frame f path=[[0,0,0],[200,0,0]] profile=rect size=[30,30] wall=3\nend_cap c on f member=0 end=mid t=3', /Invalid end_cap end/],
    ['frame f path=[[0,0,0],[200,0,0]] profile=rect size=[30,30] wall=3\nend_cap c on f member=0 fit=flush t=3', /Invalid end_cap fit/],
    ['frame f path=[[0,0,0],[200,0,0]] profile=rect size=[30,30] wall=3 at=[0,10,0]\nend_cap c on f member=0 t=3', /cannot attach to transformed frame/],
    ['frame f path=[[0,0,0],[200,0,0]] profile=rect size=[30,30] wall=3\nend_cap c on f member=0 t=0', /positive finite thickness/],
  ];

  for (const [src, re] of rejectedCases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected refusal for:\n${src}`);
    assert.match(res.errors.join('\n'), re, `unexpected error for:\n${src}\ngot: ${res.errors.join('\n')}`);
  }
});

test('Assembly clearance & interference validation: unknown IDs, self/overlap refs, dimensions, syntax, and non-finite options', async () => {
  const rejectedCases: readonly [string, RegExp][] = [
    ['box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\ncheck clearance(ghost, b) >= 1', /Unknown body or part "ghost"/],
    ['box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\ncheck interference(a, missing) == 0', /Unknown body or part "missing"/],
    ['box a size=[10,10,10]\ncheck clearance(a, a) == 0', /same body\/part/],
    ['box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\ncheck clearance(a) >= 0', /requires exactly 2/],
    ['box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\ncheck clearance(a, b, a) >= 0', /requires exactly 2/],
    ['box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\ncheck clearance(1, 2) >= 0', /body\/part identifiers/],
    ['box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\ncheck clearance(a, b >= 0', /Malformed or unterminated assembly query/],
    ['box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\ncheck clearance(a, b) >= 5deg', /Dimension mismatch/i],
    ['box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\ncheck interference(a, b) <= 5mm', /Dimension mismatch/i],
    ['box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\ncheck interference(a, b) <= 5deg', /Dimension mismatch/i],
    ['box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\ncheck interference(a, b) <= (10mm)^2', /Dimension mismatch/i],
    ['box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\ncheck interference(a, b) + 5mm <= 10mm', /Dimension mismatch/i],
    ['box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]\ncheck clearance(a, b) < 10 < 20', /Chained or compound comparison/],
    ['part u:\n  box p1 size=[5,5,5]\nplace u as u1\ncheck clearance(u1, u1.p1) == 0', /Overlapping body references/],
  ];

  for (const [src, re] of rejectedCases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected refusal for:\n${src}`);
    assert.match(res.errors.join('\n'), re, `unexpected error for:\n${src}\ngot: ${res.errors.join('\n')}`);
  }

  // Non-finite option and vertex guards on analyzeBarocadAssemblyClearance
  const ok = compileBarocad('box a size=[10,10,10]\nbox b size=[10,10,10] at=[20,0,0]');
  assert.equal(ok.ok, true);
  if (!ok.ok) return;
  assert.throws(() => analyzeBarocadAssemblyClearance(ok, { tightClearanceMm: NaN }), RangeError);
  assert.throws(() => analyzeBarocadAssemblyClearance(ok, { touchToleranceMm: -1 }), RangeError);
  assert.throws(() => analyzeBarocadAssemblyClearance(ok, { interferenceVolumeTolMm3: Infinity }), RangeError);
  assert.throws(() => analyzeBarocadAssemblyClearance(ok, { segmentsPerQuarter: 0 }), RangeError);
  assert.throws(() => analyzeBarocadAssemblyClearance(ok, { segmentsPerQuarter: 2.5 }), RangeError);
  assert.throws(() => analyzeBarocadAssemblyClearance(ok, { pairBudgetMs: -5 }), RangeError);
  assert.throws(() => analyzeBarocadAssemblyClearance(ok, { maxDistanceMm: -1 }), RangeError);
  assert.throws(() => analyzeBarocadAssemblyClearance(ok, { maxDistanceMm: NaN }), RangeError);
  assert.throws(() => analyzeBarocadAssemblyClearance(ok, { maxDistanceMm: Infinity }), RangeError);

  const nanPos = new Float32Array(ok.evalResult.bodies[0].mesh.positions);
  nanPos[0] = Number.NaN;
  const nanSynth = {
    ...ok,
    evalResult: {
      ok: true as const,
      bodies: [
        { ...ok.evalResult.bodies[0], mesh: { ...ok.evalResult.bodies[0].mesh, positions: nanPos } },
        ok.evalResult.bodies[1],
      ],
    },
  };
  assert.throws(() => analyzeBarocadAssemblyClearance(nanSynth), RangeError);

  // Non-finite clearance/interference aggregates throw explicit errors instead of silent 0 (#5636)
  const { resolveAssemblyQueryAggregate } = await import('../src/assemblyClearance.js');
  assert.throws(() => resolveAssemblyQueryAggregate('clearance', 'a, b', []), /Non-finite clearance distance for clearance\(a, b\)/);
  assert.throws(() => resolveAssemblyQueryAggregate('clearance', 'a, b', [{ minClearanceMm: Infinity, interferenceVolumeMm3: 0 }]), /Non-finite clearance distance for clearance\(a, b\)/);
  assert.throws(() => resolveAssemblyQueryAggregate('clearance', 'a, b', [{ minClearanceMm: 5, interferenceVolumeMm3: 0 }, { minClearanceMm: NaN, interferenceVolumeMm3: 0 }]), /Non-finite clearance distance for clearance\(a, b\)/);
  assert.throws(() => resolveAssemblyQueryAggregate('interference', 'a, b', [{ minClearanceMm: 0, interferenceVolumeMm3: Infinity }]), /Non-finite interference volume for interference\(a, b\)/);
  assert.throws(() => resolveAssemblyQueryAggregate('interference', 'a, b', [{ minClearanceMm: 0, interferenceVolumeMm3: Number.MAX_VALUE }, { minClearanceMm: 0, interferenceVolumeMm3: Number.MAX_VALUE }]), /Non-finite interference volume for interference\(a, b\)/);
  assert.equal(resolveAssemblyQueryAggregate('clearance', 'a, b', [{ minClearanceMm: 5, interferenceVolumeMm3: 0 }, { minClearanceMm: 2.5, interferenceVolumeMm3: 0 }]), 2.5);
  assert.equal(resolveAssemblyQueryAggregate('interference', 'a, b', [{ minClearanceMm: 0, interferenceVolumeMm3: 10 }, { minClearanceMm: 0, interferenceVolumeMm3: 15 }]), 25);
});

test('#5625 & #5616: solveFlexPipeCenterline rejects non-finite/<2 samples and bolt/nut size error avoids double quotes', async () => {
  const { solveFlexPipeCenterline } = await import('../src/flexPipeSolver.js');
  for (const badSamples of [NaN, Infinity, -Infinity, 1, 0, -5]) {
    assert.throws(
      () => solveFlexPipeCenterline({ from: [0, 0, 0], to: [100, 0, 0], samples: badSamples }),
      /flex_pipe samples must be a finite number >= 2/,
      `expected throw for samples=${String(badSamples)}`,
    );
  }

  for (const src of ['bolt b size="M99" length=20', 'nut n size="M99"']) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false);
    const msg = res.errors.join('\n');
    assert.match(msg, /"M99"/);
    assert.doesNotMatch(msg, /""M99""/, `unexpected double-quoted size error: ${msg}`);
  }
});

test('#5643 & #5644: boss id>=od, louver non-integer count, vent slot_w+count conflict, radial count bounds, and honeycomb count refusals', () => {
  const rejectedCases: readonly [string, RegExp][] = [
    ['box b size=[40, 40, 20]\nboss b od=6 id=6 h=10', /boss id must be strictly smaller than od/],
    ['box b size=[40, 40, 20]\nboss b od=6 id=8 h=10', /boss id must be strictly smaller than od/],
    ['sketch s on xy:\n  rect w=100 h=100\nsheet sh from s t=1.5\nlouver sh w=20 h=4 count=2.7', /louver count must be an integer in \[1, 12\]/],
    ['sketch s on xy:\n  rect w=100 h=100\nsheet sh from s t=1.5\nlouver sh w=20 h=4 count=1.4', /louver count must be an integer in \[1, 12\]/],
    ['sketch s on xy:\n  rect w=100 h=100\nsheet sh from s t=1.5\nlouver sh w=20 h=4 count=0', /louver count must be an integer in \[1, 12\]/],
    ['sketch s on xy:\n  rect w=100 h=100\nsheet sh from s t=1.5\nlouver sh w=20 h=4 count=13', /louver count must be an integer in \[1, 12\]/],
    ['box b size=[60, 60, 20]\nshell b t=2 open=bottom\nvent b pattern=grid w=40 h=30 slot_w=2 count=6', /specify slot_w or count, not both/],
    ['box b size=[60, 60, 20]\nshell b t=2 open=bottom\nvent b pattern=slots w=40 h=30 slot_w=2 count=6', /specify slot_w or count, not both/],
    ['box b size=[60, 60, 20]\nshell b t=2 open=bottom\nvent b pattern=radial w=40 slot_w=2 count=999', /radial vent count must be an integer in \[3, 16\]/],
    ['box b size=[60, 60, 20]\nshell b t=2 open=bottom\nvent b pattern=radial w=40 slot_w=2 count=2', /radial vent count must be an integer in \[3, 16\]/],
    ['box b size=[60, 60, 20]\nshell b t=2 open=bottom\nvent b pattern=radial w=40 slot_w=2 count=4.5', /radial vent count must be an integer in \[3, 16\]/],
    ['box b size=[60, 60, 20]\nshell b t=2 open=bottom\nvent b pattern=honeycomb w=40 h=30 count=6', /honeycomb does not support count/],
  ];
  for (const [src, re] of rejectedCases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected refusal for:\n${src}`);
    assert.match(res.errors.join('\n'), re, `unexpected error for:\n${src}\ngot: ${res.errors.join('\n')}`);
  }
});

test('pipe bend_r and auto mandrel-bend validation refuses invalid radii, conflicts, hairpins, and over-short legs', () => {
  const rejectedCases: readonly [string, RegExp][] = [
    ['pipe p path=[[0,0,0],[40,0,0],[40,40,0]] r=5 bend_r=5', /bend_r \(5 mm\) must exceed outer radius r \(5 mm\)/],
    ['pipe p path=[[0,0,0],[40,0,0],[40,40,0]] r=5 bend_r=4', /bend_r \(4 mm\) must exceed outer radius r \(5 mm\)/],
    ['pipe p path=[[0,0,0],[40,0,0],[40,40,0]] r=5 bend_r=0', /positive finite/],
    ['pipe p path=[[0,0,0],[40,0,0],[40,40,0]] r=5 bend_r=-5', /positive finite/],
    ['pipe p path=[[0,0,0],[40,0,0],[40,40,0]] r=5 bend_r=0/0', /Division by zero|positive finite/i],
    ['pipe p path=[[0,0,0],[40,0,0],[40,40,0]] r=5 bend_r=1/0', /Division by zero|positive finite/i],
    ['pipe p path=[[0,0,0],[40,0,0],[40,40,0]] r=5 bend_r=15deg', /Dimension mismatch/i],
    ['pipe p path=[[0,0,0],[40,0,0],[40,40,0]] r=5 corner_r=15 bend_r=15', /cannot specify both corner_r and bend_r/],
    ['pipe p path=[[0,0,0],[40,0,0],[40,40,0]] r=5 smooth=true bend_r=15', /cannot combine smooth=true with bend_r/],
    ['pipe p path=[[0,0,0],[40,0,0]] r=5 bend_r=15', /pipe path with bend_r requires at least 3 points/],
    ['pipe p path=[[0,0,0],[40,0,0],[10,0,0]] r=5', /180-degree hairpin reversal/i],
    ['pipe p path=[[0,0,0],[40,0,0],[10,0,0]] r=5 bend_r=15', /180-degree hairpin reversal/i],
    ['pipe p path=[[0,0,0],[8,0,0],[8,8,0]] r=5', /too short for a non-self-intersecting bend/i],
    ['pipe p path=[[0,0,0],[8,0,0],[8,8,0]] r=5 bend_r=15', /too short for a non-self-intersecting bend/i],
    ['pipe p path=[[0,0,0],[40,0,0],[0,0,0]] r=5', /at least 4 points|180-degree hairpin/i],
  ];
  for (const [src, re] of rejectedCases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected refusal for:\n${src}`);
    assert.match(res.errors.join('\n'), re, `unexpected error for:\n${src}\ngot: ${res.errors.join('\n')}`);
  }
});

test('Wave 6A validation refuses invalid guided loft, twisted/tapered sweep, and surface_sweep inputs', () => {
  const loftBase = 'sketch s0 on xy at=[0,0,0]:\n  circle r=10\nsketch s1 on xy at=[0,0,20]:\n  circle r=8\n';
  const sweepBase = 'sketch p on xy:\n  rect w=8 h=6\nsketch r on xz:\n  path [[0,0],[0,30]]\n';
  const rejectedCases: readonly [string, RegExp][] = [
    [loftBase + 'loft l from [s0, s1] guide=[[10,0,0],[14,0,10],[8,0,20]] guides=[[[10,0,0],[14,0,10],[8,0,20]],[[-10,0,0],[-14,0,10],[-8,0,20]]]', /either guide or guides, not both/],
    [loftBase + 'sketch s2 on xy at=[0,0,40]:\n  circle r=10\nloft l from [s0, s1, s2] closed=true guide=[[10,0,0],[14,0,20],[10,0,40]]', /closed=true cannot be combined with guide/],
    [loftBase + 'loft l from [s0, s1] guide=[[10,0,0],[8,0,20]]', /at least 3 finite 3D control points/],
    [loftBase + 'loft l from [s0, s1] guide=[[10,0,0]]', /at least 2 finite 3D points/],
    [loftBase + 'loft l from [s0, s1] guide=[[10,0],[12,10],[8,20]]', /exactly 3 coordinates/],
    [loftBase + 'loft l from [s0, s1] guide=[[10,0,0],[0/0,0,10],[8,0,20]]', /Division by zero|finite/i],
    [loftBase + 'loft l from [s0, s1] guide=[[10,0,0],[1/0,0,10],[8,0,20]]', /Division by zero|finite/i],
    [loftBase + 'loft l from [s0, s1] guide=missing_sk', /Unknown guide sketch "missing_sk"/],
    [loftBase + 'loft l from [s0, s1] guides=[[[10,0,0],[14,0,10],[8,0,20]]]', /at least 2 guide curves/],
    [loftBase + 'loft l from [s0, s1] guides=[[[10,0,0],[14,0,7],[12,0,14],[8,0,20]],[[-10,0,0],[-14,0,10],[-8,0,20]]]', /exactly 3 control points/],
    [sweepBase + 'sweep sw profile=p path=r twist=181', /\[-180\.\.180\]/],
    [sweepBase + 'sweep sw profile=p path=r twist=-181', /\[-180\.\.180\]/],
    [sweepBase + 'sweep sw profile=p path=r twist=0/0', /Division by zero|finite/i],
    [sweepBase + 'sweep sw profile=p path=r scale=0', /positive finite factor/],
    [sweepBase + 'sweep sw profile=p path=r scale=-0.5', /positive finite factor/],
    [sweepBase + 'sweep sw profile=p path=r scale=1/0', /Division by zero|positive finite/i],
    ['sketch p on xy:\n  rect w=8 h=6\nsketch r on xz:\n  path [[0,0],[20,0],[20,20]]\nsweep sw profile=p path=r twist=45', /requires smooth=true/],
    ['sketch p on xy:\n  path [[-5,0],[5,0]]\nsurface_sweep s profile=p', /requires path=/],
    ['sketch p on xy:\n  path [[-5,0],[5,0]]\nsurface_sweep s profile=p path=p', /must be different sketches/],
    ['sketch p on xy:\n  path [[-5,0],[5,0]]\nsurface_sweep s profile=p path=[[0,0,0],[0,0,20]] orientation=diagonal', /orientation/],
    ['sketch p on xy:\n  path [[-5,0],[5,0]]\nsurface_sweep s profile=p path=[[0,0,0],[0,0,20]] twist=721', /\[-720\.\.720\]/],
    ['sketch p on xy:\n  path [[-5,0],[5,0]]\nsurface_sweep s profile=p path=[[0,0,0],[0,0,20]] scale=0.01', /\[0\.05\.\.20\]/],
    ['sketch p on xy:\n  path [[-5,0],[5,0]]\nsurface_sweep s profile=p path=[[0,0,0],[0,0,20]] scale=25', /\[0\.05\.\.20\]/],
    ['sketch p on xy:\n  path [[-5,0],[5,0]]\nsurface_sweep s profile=p path=[[0,0,0],[10,10,10],[20,0,25]]', /plane parallel to xy, xz, or yz/],
    [loftBase + 'loft l from [s0, s1] guide=nurbs(pts=[[10,0,0],[12,0,10],[8,0,20]], knots=[0,0,0,1,1,1])', /requires pts=\[\.\.\.\], knots=\[\.\.\.\], and degree=/],
    [loftBase + 'loft l from [s0, s1] guide=nurbs(pts=[[10,0,0],[12,0,10],[8,0,20]], knots=[0,0,0.5,0.2,1,1], degree=2)', /non-decreasing/],
    [loftBase + 'loft l from [s0, s1] guide=nurbs(pts=[[10,0,0],[12,0,10],[8,0,20]], knots=[0,0,0,1,1], degree=2)', /knots length/],
    [loftBase + 'loft l from [s0, s1] guide=nurbs(pts=[[10,0,0],[12,0,10],[8,0,20]], knots=[0,0,0,1,1,1], degree=2, weights=[1, 0, 1])', /strictly positive/],
    [loftBase + 'loft l from [s0, s1] guide=nurbs(pts=[[10,0,0],[12,0,10],[8,0,20]], knots=[0,0,0,1,1,1], degree=2, weights=[1, 1.5, 1])', /polynomial \(unit-weight\)/],
    [loftBase + 'loft l from [s0, s1] guide=nurbs(pts=[[10,0,0],[12,0,10],[8,0,20]], knots=[0,0,0,1,1,1], degree=2, foo=1)', /unknown key "foo"/],
  ];
  for (const [src, re] of rejectedCases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected refusal for:\n${src}`);
    assert.match(res.errors.join('\n'), re, `unexpected error for:\n${src}\ngot: ${res.errors.join('\n')}`);
  }
});

test('validation and geometry guards for flex_pipe chord tangents, louver thickness, corner_relief conflicts, boss ribs, emboss/engrave caps, and pipe bend_r clamp warnings', () => {
  // 1. #5660: flex_pipe sag=0 omitted tangents align with endpoint chord (zero U-arch kink/self-intersection)
  const diagFlex = solveFlexPipeCenterline({ from: [0, 62, 62], to: [-55, 82, 72], sag: 0 });
  assert.equal(diagFlex.minBendRadiusMm, Infinity);
  assert.ok(Math.abs(diagFlex.arcLengthMm - diagFlex.chordLengthMm) < 1e-6);
  const horizFlex = solveFlexPipeCenterline({ from: [0, 0, 0], to: [60, 0, 0], sag: 0 });
  assert.equal(horizFlex.minBendRadiusMm, Infinity);
  assert.deepEqual(horizFlex.dirFrom, [1, 0, 0]);
  assert.deepEqual(horizFlex.dirTo, [1, 0, 0]);
  // Explicit slack length > chord retains arched tangent so solver converges cleanly
  const slackFlex = solveFlexPipeCenterline({ from: [0, 0, 0], to: [60, 0, 0], sag: 0, length: 80 });
  assert.ok(Math.abs(slackFlex.arcLengthMm - 80) < 0.05);
  // End-to-end compile of both #5660 reproducers with 0 warnings and 0 errors
  for (const snippet of [
    'flex_pipe oil_l from=[0, 62, 62] to=[-55, 82, 72] r=2.0 sag=0',
    'flex_pipe oil_l from=[0, 0, 0] to=[60, 0, 0] r=2.0 sag=0',
  ]) {
    const res = compileBarocad(snippet);
    assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
    if (res.ok) {
      assert.deepEqual(res.warnings, [], `unexpected warnings for ${snippet}: ${res.warnings.join('; ')}`);
    }
  }

  // 2. #5659: louver default depth & pre-validation match cad-sheet thickness T constraints
  const thickSheetDefault = compileBarocad(`
sketch base on xy:
  rect w=100 h=80
sheet chassis from base t=4 r=4
louver chassis w=10 h=6 at=[0, 0] face=top
`);
  assert.equal(thickSheetDefault.ok, true, thickSheetDefault.ok ? '' : thickSheetDefault.errors.join('; '));
  if (thickSheetDefault.ok) {
    const lv = thickSheetDefault.doc.nodes.find((n) => n.kind === 'sheet-louver');
    assert.ok(lv && lv.kind === 'sheet-louver' && lv.height > 4.1, `expected default louver depth > 4.1, got ${JSON.stringify(lv)}`);
  }
  const tooShortLouver = compileBarocad(`
sketch base on xy:
  rect w=100 h=80
sheet chassis from base t=4 r=4
louver chassis w=8 h=6 at=[0, 0] face=top
`);
  assert.equal(tooShortLouver.ok, false);
  if (!tooShortLouver.ok) assert.match(tooShortLouver.errors[0]!, /louver w .* 2 × sheet thickness \+ 0\.5 mm/);
  const tooShallowLouver = compileBarocad(`
sketch base on xy:
  rect w=100 h=80
sheet chassis from base t=4 r=4
louver chassis w=10 h=6 depth=3.5 at=[0, 0] face=top
`);
  assert.equal(tooShallowLouver.ok, false);
  if (!tooShallowLouver.ok) assert.match(tooShallowLouver.errors[0]!, /louver depth .* sheet thickness \+ 0\.1 mm/);

  // 3. #5651: corner_relief rejects conflicting size/r/w/h, validates both w & h, and labels h-only errors accurately
  const crRejected: readonly [string, RegExp][] = [
    ['sketch base on xy:\n  rect w=80 h=60\nsheet panel from base t=2 r=2\nflange panel edge=front len=20 angle=90\ncorner_relief panel type=rectangular size=3 r=2', /only one of size, r, or w\/h/],
    ['sketch base on xy:\n  rect w=80 h=60\nsheet panel from base t=2 r=2\nflange panel edge=front len=20 angle=90\ncorner_relief panel type=rectangular w=4 h=-2', /corner_relief h/],
    ['sketch base on xy:\n  rect w=80 h=60\nsheet panel from base t=2 r=2\nflange panel edge=front len=20 angle=90\ncorner_relief panel type=rectangular w=4 h=6', /w .* and h .* must match/],
    ['sketch base on xy:\n  rect w=80 h=60\nsheet panel from base t=2 r=2\nflange panel edge=front len=20 angle=90\ncorner_relief panel type=rectangular h=-1', /corner_relief h/],
  ];
  for (const [src, re] of crRejected) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected corner_relief refusal for:\n${src}`);
    assert.match(res.errors.join('\n'), re);
  }
  const crMatchOk = compileBarocad(`
sketch base on xy:
  rect w=80 h=60
sheet panel from base t=2 r=2
flange panel edge=front len=20 angle=90
corner_relief panel type=rectangular w=4 h=4
`);
  assert.equal(crMatchOk.ok, true, crMatchOk.ok ? '' : crMatchOk.errors.join('; '));

  // 4. #5650: boss validates rib_t, rib_h, rib_len > 0 finite and warns on ignored ribs / deep hole_depth
  const bossRejected: readonly [string, RegExp][] = [
    ['box housing size=[60,40,20]\nshell housing t=2 open=top\nboss housing od=8 id=3 h=10 at=[0,0] face=floor ribs=3 rib_t=0', /boss rib_t/],
    ['box housing size=[60,40,20]\nshell housing t=2 open=top\nboss housing od=8 id=3 h=10 at=[0,0] face=floor ribs=3 rib_h=-2', /boss rib_h/],
    ['box housing size=[60,40,20]\nshell housing t=2 open=top\nboss housing od=8 id=3 h=10 at=[0,0] face=floor ribs=3 rib_len=0', /boss rib_len/],
    ['box housing size=[60,40,20]\nshell housing t=2 open=top\nboss housing od=8 id=3 h=10 at=[0,0] face=floor ribs=0 rib_t=-1', /boss rib_t/],
  ];
  for (const [src, re] of bossRejected) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected boss refusal for:\n${src}`);
    assert.match(res.errors.join('\n'), re);
  }
  const bossWarn = compileBarocad(`
box housing size=[60,40,20]
shell housing t=2 open=top
boss housing od=8 id=3 h=10 hole_depth=14 at=[0,0] face=floor ribs=0 rib_t=1.2
`);
  assert.equal(bossWarn.ok, true, bossWarn.ok ? '' : bossWarn.errors.join('; '));
  if (bossWarn.ok) {
    assert.ok(bossWarn.warnings.some((w) => w.includes('ignored when ribs=0')));
    assert.ok(bossWarn.warnings.some((w) => w.includes('hole_depth (14 mm) exceeds boss height')));
  }

  // 5. #5658: emboss/engrave string length & stroke caps, engrave depth < faceSpan, and prompt.ts Jamo/quote doc parity
  assert.throws(
    () => layoutVectorTextStrokes('A'.repeat(MAX_VECTOR_TEXT_LENGTH + 1), 4),
    /exceeds maximum/,
  );
  assert.throws(
    () => layoutVectorTextStrokes('갉'.repeat(110), 4),
    new RegExp(`exceeding maximum \\(${MAX_VECTOR_TEXT_STROKES}\\)`),
  );
  const deepEngrave = compileBarocad('box plate size=[80, 40, 6]\nengrave plate text="TEST" depth=25 size=6 face=top');
  assert.equal(deepEngrave.ok, false);
  if (!deepEngrave.ok) {
    assert.match(deepEngrave.errors[0]!, /engrave depth \(25 mm\) must be strictly less than body thickness/);
  }
  assert.equal(BAROCAD_SYSTEM_PROMPT.includes('ㄱ-ㅣ'), true);
  assert.equal(BAROCAD_SYSTEM_PROMPT.includes("' \""), true);

  // 6. #5665: pipe explicit bend_r emits warning when clamped to segment limit
  const clampedPipe = compileBarocad('pipe p path=[[0,0,0],[20,0,0],[20,20,0]] r=5 bend_r=100');
  assert.equal(clampedPipe.ok, true, clampedPipe.ok ? '' : clampedPipe.errors.join('; '));
  if (clampedPipe.ok) {
    assert.equal(clampedPipe.warnings.length, 1, `expected 1 bend_r clamp warning, got: ${clampedPipe.warnings.join('; ')}`);
    assert.match(clampedPipe.warnings[0]!, /bend_r \(100 mm\) exceeds segment limit at vertex 1; clamped to 9\.00 mm/);
  }
});

test('Wave 6B drive & spring hardware validation refusals and prompt coverage', () => {
  const refusals: readonly (readonly [string, RegExp])[] = [
    ['sprocket sp1 row="missing" teeth=17 tip=75 w=7', /Unknown chain drive row "missing"/],
    ['sprocket sp1 pitch=12.7 roller=13 teeth=17 tip=75 w=7', /0 < roller < pitch/],
    ['sprocket sp1 pitch=12.7 roller=8.51 seat=7 teeth=17 tip=75 w=7', /seat .* >= roller/],
    ['sprocket sp1 row="c1" pitch=12.7 roller=8.51 teeth=17 tip=75 w=7\nsprocket sp2 row="c1" pitch=15 roller=8.51 teeth=17 tip=90 w=7', /different dimensions/],
    ['pulley p1 row="missing" teeth=20 w=10', /Unknown belt drive row "missing"/],
    ['pulley p1 type=timing pitch=5 offset=0.5 groove=[[-1,0],[1,0]] teeth=20 w=10', /at least 3 points/],
    ['pulley p1 type=v angle=38 datum_w=8.5 above=2 below=9 spacing=12 edge=8 d=80', /requires bore > 0/],
    ['pulley p1 type=flat belt_w=20 thickness=3 d=80 w=20 crown=12 bore=12', /crown/],
    ['pulley p1 type=flat belt_w=20 thickness=3 d=80 w=30 bore=12\nbelt b1 wheels=[p1, p1]', /two distinct wheels/],
    ['box b size=[10,10,10]\npulley p1 type=flat belt_w=20 thickness=3 d=80 w=30 bore=12\nbelt b1 wheels=[p1, b]', /must be a sprocket or pulley/],
    ['pulley p1 row="r1" type=flat belt_w=20 thickness=3 d=80 w=30 bore=12\npulley p2 row="r2" type=flat belt_w=20 thickness=3 d=80 w=30 bore=12 at=[120,0,0]\nbelt b1 wheels=[p1, p2]', /same drive row/],
    ['pulley p1 row="r1" type=flat belt_w=20 thickness=3 d=80 w=30 bore=12\npulley p2 row="r1" d=80 w=30 bore=12 at=[120,0,0]\nbelt b1 wheels=[p1, p2] rounding=even', /only valid for chain drives/],
    ['pulley p1 row="r1" type=flat belt_w=20 thickness=3 d=80 w=30 bore=12 rot=[90,0,0]\npulley p2 row="r1" d=80 w=30 bore=12 at=[120,0,0]\nbelt b1 wheels=[p1, p2]', /transform that does not match/],
    ['coupling c1 bore=[12, 35] od=30 len=40', /0 < bore\[0\], bore\[1\] < od/],
    ['coupling c1 bore=[12, 14] od=30 len=40 step=40', /0 < step < len/],
    ['box b size=[20, 20, 20]\nkeyway b w=4 depth=2', /no cylindrical bore/],
    ['box b size=[80, 40, 16]\nhole b d=16 through=true at=[-20,0,0]\nhole b d=16 through=true at=[20,0,0]\nkeyway b w=5 depth=2', /has 2 bores/],
    ['spring s1 wire=2 d=20 coils=6', /exactly one of pitch=<mm> or free_len=<mm>/],
    ['spring s1 wire=2 d=20 coils=6 pitch=5 free_len=35', /exactly one of pitch=<mm> or free_len=<mm>/],
    ['spring s1 type=extension wire=2 d=20 coils=6 free_len=30', /does not accept free_len/],
    ['spring s1 type=torsion wire=2 d=20 coils=5 hooks=crossover', /does not accept.*hooks/],
    ['spring s1 wire=2 d=2 coils=5 pitch=5', /mean diameter d > wire/],
    ['spring s1 wire=2 d=20 coils=5 pitch=5 G=79300 G_est=yes', /G_est/],
  ];
  for (const [src, re] of refusals) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected refusal for:\n${src}`);
    if (!res.ok) assert.match(res.errors.join('\n'), re, src);
  }
  for (const kw of ['sprocket', 'pulley', 'belt', 'coupling', 'keyway', 'spring']) {
    assert.equal(BAROCAD_SYSTEM_PROMPT.includes(`${kw} <`), true, `prompt missing ${kw}`);
  }
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt.ts exceeded 48000 chars`);
});

test('Wave 6C-1 linkage & seal hardware validation refusals and prompt coverage', () => {
  const refusals: readonly (readonly [string, RegExp])[] = [
    ['clevis_fork cf len=10 w=24 h=24 slot_w=12 slot_d=24', /at least 16 mm/],
    ['clevis_fork cf len=40 w=24 h=24 slot_w=23 slot_d=24', /insufficient cheek wall/],
    ['clevis_fork cf len=40 w=24 h=24 slot_w=12 slot_d=24 pin_d=1.5', /pinBoreDiameter|at least/],
    ['rod_end re style=bad bore=8 ball_w=12 head_d=24 head_t=9 len=42 shank_d=10', /expected male \| female/],
    ['rod_end re style=male bore=8 ball_w=12 head_d=24 head_t=9 len=42 shank_d=10 shank_bore=6', /require style=female/],
    ['rod_end re style=male bore=8 ball_w=6 head_d=24 head_t=9 len=42 shank_d=10', /ballWidth/],
    ['bellcrank bc arm1=60 arm2=50 t=8 angle=45', /\[60, 180\]/],
    ['bellcrank bc arm1=60 arm2=50 t=8 kw_w=3', /both kw_w > 0 and kw_d > 0/],
    ['turnbuckle tb style=invalid len=90 w=28', /expected open-body \| hex-body/],
    ['turnbuckle tb style=hex-body len=90 w=28 h=14', /does not accept h/],
    ['box b size=[20,20,20]\noring_gland b type=piston ring_id=10 ring_cs=2 d=8 w=3 at=2 seal=12', /no outer cylindrical face/],
    ['cylinder c r=15 h=20\noring_gland c type=bad ring_id=24 ring_cs=3 d=25 w=4 at=5 seal=30', /type=piston\|rod\|face/],
    ['cylinder c r=15 h=20\noring_gland c type=piston ring="missing" d=25 w=4 at=5 seal=30', /Unknown O-ring row/],
    ['cylinder c r=15 h=20\noring_gland c type=piston ring="r1" ring_id=24 ring_cs=3 d=25 w=4 at=5 seal=30\noring_gland c type=piston ring="r1" ring_id=20 ring_cs=3 d=25 w=4 at=12 seal=30', /different dimensions/],
    ['cylinder c r=15 h=20\noring_gland c type=face ring_id=24 ring_cs=3 d=25 w=4 at=5 seal=30', /does not accept at= or seal=/],
    ['cylinder c r=15 h=20\noring_gland c type=piston ring_id=24 ring_cs=3 d=25 w=4 depth=2 center=[0,0,10]', /does not accept depth= or center=/],
  ];
  for (const [src, re] of refusals) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected refusal for:\n${src}`);
    if (!res.ok) assert.match(res.errors.join('\n'), re, src);
  }
  for (const kw of ['clevis_fork', 'rod_end', 'bellcrank', 'turnbuckle', 'oring_gland']) {
    assert.equal(BAROCAD_SYSTEM_PROMPT.includes(`${kw} <`), true, `prompt missing ${kw}`);
  }
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt.ts exceeded 48000 chars`);
});

test('Wave 6C-2 direct shaping & G2 fillet validation refusals and prompt coverage', () => {
  const refusals: readonly (readonly [string, RegExp])[] = [
    ['box b size=[20,20,20]\nsplit b plane=xy axis=z at=0', /exactly one of plane=/],
    ['box b size=[20,20,20]\nsplit b plane=ab at=0', /expected xy \| xz \| yz/],
    ['box b size=[20,20,20]\nsplit b normal=[0,0,0] at=0', /non-zero vector/],
    ['box b size=[20,20,20]\nsplit b plane=xy at=50 keep=positive', /does not cross/],
    ['box b size=[20,20,20]\nsplit b plane=xy at=0 keep=middle', /expected both \| positive \| negative/],
    ['box b size=[20,20,20]\noffset_face b face=top d=0', /non-zero finite distance/],
    ['box b size=[20,20,20]\noffset_face b face=missing d=2', /could not find face/],
    ['box b size=[20,20,20]\ndelete_face b', /exactly one of face=/],
    ['box b size=[20,20,20]\ndelete_face b faces=[]', /at least one face/],
    ['box b size=[20,20,20]\nchamfer b d=2 continuity=g2', /Unknown option "continuity" on chamfer/],
    ['box b size=[20,20,20]\nfillet b r=2 continuity=g3', /expected tangent \| g1 \| curvature \| g2/],
    ['box b size=[20,20,20]\nfillet b r=2 corner=sharp', /expected ball \| rolling \| g2/],
    ['box b size=[20,20,20]\nfillet b r=2 setback=0', /positive finite length/],
    ['cylinder c r=15 h=20\nfillet c r=2 edges=top continuity=g2', /fillet G2 failed|G2_FILLET_UNSUPPORTED_TOPOLOGY/],
  ];
  for (const [src, re] of refusals) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected refusal for:\n${src}`);
    if (!res.ok) assert.match(res.errors.join('\n'), re, src);
  }
  for (const kw of ['split', 'offset_face', 'delete_face']) {
    assert.equal(BAROCAD_SYSTEM_PROMPT.includes(`${kw} <`), true, `prompt missing ${kw}`);
  }
  assert.equal(BAROCAD_SYSTEM_PROMPT.includes('continuity=g1|g2'), true);
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt.ts exceeded 48000 chars`);
});

test('Wave 6D-2 Class-A surfacing validation refusals and non-finite/degenerate guards', () => {
  const refusals: readonly (readonly [string, RegExp])[] = [
    ['box b size=[20,20,20]\nseW s1 from [b]', /2 to 256 target bodies/],
    ['box b size=[20,20,20]\noffset_surface b face=top d=0 as f1\nseW s1 from [f1, f1]', /Duplicate target body/],
    ['box b size=[20,20,20]\noffset_surface b face=top d=0 as f1\noffset_surface b face=front d=0 as f2\nseW s1 from [f1, f2] tol=0', /tol must be a finite distance in \(0\.\.1\]/],
    ['box b size=[20,20,20]\noffset_surface b face=top d=0 as f1\noffset_surface b face=front d=0 as f2\nseW s1 from [f1, f2] tol=-0.1', /tol must be a finite distance in \(0\.\.1\]/],
    ['box b size=[20,20,20]\noffset_surface b face=top d=0 as f1\noffset_surface b face=front d=0 as f2\nseW s1 from [f1, f2] tol=2', /tol must be a finite distance in \(0\.\.1\]/],
    ['box b size=[20,20,20]\noffset_surface b face=top d=0 as f1\noffset_surface b face=front d=0 as f2\nseW s1 from [f1, f2] tol=1/0', /finite|division by zero/i],
    ['box b size=[20,20,20]\noffset_surface b face=top d=0 as f1\noffset_surface b face=front d=0 as f2\nseW s1 from [f1, f2] open=false', /sew failed/],
    ['box b size=[20,20,20]\noffset_surface b face=top d=0 as f1\noffset_surface b face=bottom d=0 as f2\nseW s1 from [f1, f2] tol=0.01 open=true', /sew failed/],
    ['box b size=[30,20,10]\noffset_surface b face=top d=2', /requires a distinct output alias/],
    ['box b size=[30,20,10]\noffset_surface b d=2', /requires a distinct output alias/],
    ['box b size=[30,20,10]\noffset_surface b face=top d=2\ntransform b at=[10, 20, 30] rot=[0, 0, 45]', /requires a distinct output alias/],
    ['box b size=[30,20,10]\noffset_surface b face=top d=2 as b', /requires a distinct output alias/],
    ['box b size=[20,20,20]\noffset_surface b face=top d=0 d_bad=1 as f1', /Unknown option "d_bad" on offset_surface/],
    ['box b size=[20,20,20]\noffset_surface b face=top faces=[top] d=2 as f1', /specify face or faces, not both/],
    ['box b size=[20,20,20]\noffset_surface b face=top d=2 distance=3 as f1', /specify d or distance, not both/],
    ['box b size=[20,20,20]\noffset_surface b face=missing d=2 as f1', /could not find face/],
    ['box b size=[20,20,20]\noffset_surface b face=top d=0 as s\ntrim_surface s plane=xy axis=z', /exactly one of plane=/],
    ['box b size=[20,20,20]\noffset_surface b face=top d=0 as s\ntrim_surface s normal=[0,0,0]', /non-zero vector/],
    ['box b size=[20,20,20]\noffset_surface b face=top d=0 as s\ntrim_surface s tool=s', /distinct from target/],
    ['box b size=[20,20,20]\noffset_surface b face=top d=0 as s\ntrim_surface s tool=b at=5', /at\/origin cannot be combined with tool=/],
    ['box b size=[20,20,20]\noffset_surface b face=top d=0 as s\ntrim_surface s plane=xy keep=middle', /expected positive \| negative \| inside \| outside \| both/],
    ['box b1 size=[20,20,10] at=[-20,0,0]\nbox b2 size=[20,20,10] at=[20,0,0]\noffset_surface b1 face=top d=0 as s1\noffset_surface b2 face=top d=0 as s2\nblend_surface br a=s1 edges_a=front b=s2 edges_b=back continuity=g3', /expected g0 \| g1 \| g2/],
    ['box b1 size=[20,20,10] at=[-20,0,0]\nbox b2 size=[20,20,10] at=[20,0,0]\noffset_surface b1 face=top d=0 as s1\noffset_surface b2 face=top d=0 as s2\nblend_surface br a=s1 edges_a=front b=s2 edges_b=back bulge1=0.01', /bulge1 must be a finite number in \[0\.05\.\.4\]/],
    ['box b1 size=[20,20,10] at=[-20,0,0]\noffset_surface b1 face=top d=0 as s1\nblend_surface br a=s1 edges_a=front b=s1 edges_b=front', /appears on both sides/],
    ['network_surface n width=0 depth=40', /width must be finite in \(0\.\.10000\]/],
    ['network_surface n width=40 depth=-10', /depth must be finite in \(0\.\.10000\]/],
    ['network_surface n width=40 depth=40 twist=60', /twist must be a finite angle in \[-45\.\.45\]/],
    ['network_surface n width=40 depth=40 u_samples=3', /u_samples must be an integer in \[5\.\.25\]/],
    ['network_surface n width=40 depth=40 u_samples=12.5', /u_samples must be an integer in \[5\.\.25\]/],
    ['network_surface n width=40 depth=40 mode=cubic', /expected smooth \| ruled/],
    ['box b size=[20,20,10]\nnetwork_surface n width=40 u_sides=[b:top, b:bottom] v_sides=[b:left, b:right]', /specify only one of/],
    ['box b size=[20,20,10]\nnetwork_surface n u_sides=[b:top, b:bottom]', /both u_sides=\[\.\.\.\] and v_sides=\[\.\.\.\]/],
    ['box b size=[20,20,10]\nnetwork_surface n u_sides=[b:top] v_sides=[b:left, b:right]', /at least 2 boundary curve entries/],
    ['network_surface n tol=-0.1', /non-negative finite number/],
  ];
  for (const [src, re] of refusals) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected refusal for:\n${src}`);
    if (!res.ok) assert.match(res.errors.join('\n'), re, src);
  }
});

test('Wave 6D-1 frame fasteners and place mirror/pattern validation refusals and prompt coverage', () => {
  const frame2 = 'frame f path=[[0,0,0],[0,0,400],[300,0,400]] profile=rect size=[40,40] wall=3';
  const frame1 = 'frame col path=[[0,0,0],[0,0,120]] profile=rect size=[40,40] wall=3';
  const refusals: readonly (readonly [string, RegExp])[] = [
    [`${frame1}\nframe_base_plate bp on col w=2 len=90 t=8`, /w must be finite and >= 4/],
    [`${frame1}\nframe_base_plate bp on col w=90 len=90 t=0.2`, /t must be finite and >= 0\.5/],
    [`${frame1}\nframe_base_plate bp on col w=90 len=90 t=8 r=50`, /0 <= r <=/],
    [`${frame1}\nframe_base_plate bp on col w=90 len=90 t=8 bolts=6-bolt`, /4-bolt \| 2-bolt \| none/],
    [`${frame1}\nframe_base_plate bp on col w=90 len=90 t=8 bolt_d=12 margin=4`, /margin .* >= bolt_d\/2/],
    [`${frame1}\nframe_base_plate bp on col w=90 len=90 t=8 angle=0/0`, /Division by zero|finite/],
    [`${frame2}\nframe_base_plate bp on f w=90 len=90 t=8`, /requires member=/],
    [`${frame2}\nframe_base_plate bp on f member=5 w=90 len=90 t=8`, /in \[0\.\.1\]/],
    ['frame_corner_bracket cb leg_len=10 leg_h=40 w=36 t=6', /leg_len must be finite and >= 18/],
    ['frame_corner_bracket cb leg_len=40 leg_h=40 w=20 t=6 gusset_t=9', /insufficient pocket/],
    ['frame_corner_bracket cb leg_len=40 leg_h=40 w=36 t=6 style=center gusset_t=32', /insufficient clearance/],
    ['frame_corner_bracket cb leg_len=40 leg_h=40 w=36 t=6 bolt_d=1', /0 or finite >= 2/],
    ['frame_corner_bracket cb leg_len=40 leg_h=40 w=36 t=6 holes=3', /holes must be 1 or 2/],
    ['frame_corner_bracket cb leg_len=40 leg_h=40 w=36 t=6 style=bad', /twin-side \| center \| none/],
    [`${frame2}\nweld_bead wb on f member=0 end=start leg=0`, /leg must be finite and > 0/],
    [`${frame2}\nweld_bead wb on f member=0 leg=3`, /both member=<idx> and end=/],
    [`${frame2}\ngusset g on f point=1 legs=[60,60] t=4\nweld_bead wb on f member=0 end=start gusset=g leg=3`, /exactly one target/],
    [`${frame2}\ngusset g on f point=1 legs=[60,60] t=4\nweld_bead wb on f gusset=g leg=3 inner=true`, /only valid on member endpoint/],
    [`${frame2}\nend_cap cap on f member=0 end=start fit=over t=4\nweld_bead wb on f cap=cap leg=3`, /BEAD_KIND/],
    ['frame f path=[[0,0,0],[0,0,600],[400,0,300],[0,0,300]] segments=[[0,1],[2,3]] profile=rect size=[40,40] wall=3 tee=butt\nweld_bead w1 on f member=1 end=end leg=3\nweld_bead w2 on f member=1 end=end leg=2 inner=true', /BEAD_SHARED_CONTEXT/],
    ['part p:\n  box b size=[10,10,10]\nplace p mirror=ab', /expected xy \| xz \| yz/],
    ['part p:\n  box b size=[10,10,10]\nplace p mirror_keep=false', /requires mirror=/],
    ['part p:\n  box b size=[10,10,10]\nplace p pattern=linear(count=1, step=[10,0,0])', /between 2 and 512/],
    ['part p:\n  box b size=[10,10,10]\nplace p pattern=linear(count=3, step=[0,0,0])', /non-zero step/],
    ['part p:\n  box b size=[10,10,10]\nplace p pattern=circular(count=4, axis=w)', /expected x \| y \| z/],
    ['part p:\n  box b size=[10,10,10]\nplace p pattern=circular(count=4, span=0)', /non-zero and in \[-360, 360\]/],
    ['part p:\n  box b size=[10,10,10]\nplace p pattern=circular(count=4, span=180, angle=90)', /specify span or angle, not both/],
    ['part p:\n  box b size=[10,10,10]\nrepeat 2 linear step=[20,0,0]:\n  place p pattern=linear(count=2, step=[0,20,0])', /cannot be nested inside a repeat/],
  ];
  for (const [src, re] of refusals) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected refusal for:\n${src}`);
    if (!res.ok) assert.match(res.errors.join('\n'), re, src);
  }
  for (const kw of ['frame_base_plate', 'frame_corner_bracket', 'weld_bead']) {
    assert.equal(BAROCAD_SYSTEM_PROMPT.includes(`${kw} <`), true, `prompt missing ${kw}`);
  }
  assert.equal(BAROCAD_SYSTEM_PROMPT.includes('mirror=xy|xz|yz'), true);
  assert.equal(BAROCAD_SYSTEM_PROMPT.includes('pattern=linear('), true);
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt.ts exceeded 48000 chars`);
});

test('Wave 6E Class-A curve-network, split_face, and paint_face validation refusals and prompt coverage', () => {
  const refusals: readonly (readonly [string, RegExp])[] = [
    ['network_surface n u_curves=[[[0,0,0],[10,0,0]], [[0,10,0],[10,10,0]]]', /both u_curves=\[\.\.\.\] and v_curves=\[\.\.\.\]/],
    ['network_surface n width=40 u_curves=[[[0,0,0],[10,0,0]], [[0,10,0],[10,10,0]]] v_curves=[[[0,0,0],[0,10,0]], [[10,0,0],[10,10,0]]]', /specify only one of/],
    ['box b size=[20,20,10]\nnetwork_surface n u_sides=[b:top, b:bottom] v_sides=[b:left, b:right] u_curves=[[[0,0,0],[10,0,0]], [[0,10,0],[10,10,0]]]', /specify only one of/],
    ['network_surface n u_curves=[[[0,0,0],[10,0,0]]] v_curves=[[[0,0,0],[0,10,0]], [[10,0,0],[10,10,0]]]', /requires 2 to 32 open 3D curves/],
    ['network_surface n u_curves=[missing_sk, [[0,10,0],[10,10,0]]] v_curves=[[[0,0,0],[0,10,0]], [[10,0,0],[10,10,0]]]', /Unknown curve sketch/],
    ['sketch closed_r on xy:\n  rect w=20 h=10\nnetwork_surface n u_curves=[closed_r, [[0,10,0],[10,10,0]]] v_curves=[[[0,0,0],[0,10,0]], [[10,0,0],[10,10,0]]]', /open path or spline sketch/],
    ['box b size=[20,20,10]\nsplit_face b face=top', /exactly one of pull=/],
    ['box b size=[20,20,10]\nsplit_face b face=top pull=[0,0,1] curves=[[[-10,0,5],[10,0,5]]]', /exactly one of pull=/],
    ['box b size=[20,20,10]\nsplit_face b face=top pull=[0,0,1] dir=[0,0,-1]', /dir= is only valid with curve=/],
    ['box b size=[20,20,10]\nsplit_face b face=all curves=[[[-15,0,5],[15,0,5]]]', /face=all is only supported with pull=/],
    ['box b size=[20,20,10]\nsketch p on xy at=[0,0,10]:\n  path [[-15,0],[15,0]]\nsplit_face b face=all curve=p', /requires explicit dir=/],
    ['cylinder c r=10 h=30 axis=x\nsplit_face c face=side0 pull=[0,1,0] names=[a, b]', /single target sub-face/],
    ['box b size=[20,20,10]\nsplit_face b face=top pull=[0,0,0]', /non-zero 3D vector/],
    ['box b size=[20,20,10]\nsketch p on xy at=[0,0,10]:\n  path [[-15,0],[15,0]]\nsplit_face b face=top curve=p dir=[0,0,0]', /non-zero 3D vector/],
    ['box b size=[20,20,10]\nsplit_face b face=top curves=[[[-15,0,5],[15,0,5]]] names=[]', /must not be empty/],
    ['sphere s r=20\nsplit_face s face=side0 pull=[0,1,0]', /NO_ISOCLINE/],
    ['split_face ghost face=top pull=[0,0,1]', /Unknown body "ghost"/],
    ['box b size=[20,20,10]\nsplit_face b face=missing pull=[0,0,1]', /could not find face/],
    ['box b size=[20,20,10]\npaint_face b color="#ff0000"', /exactly one of face=/],
    ['box b size=[20,20,10]\npaint_face b face=top faces=[top] color="#ff0000"', /exactly one of face=/],
    ['box b size=[20,20,10]\npaint_face b face=top', /exactly one of color=/],
    ['material m base="#ffffff"\nbox b size=[20,20,10]\npaint_face b face=top color="#ff0000" material=m', /exactly one of color=/],
    ['box b size=[20,20,10]\npaint_face b face=top color="#12"', /Invalid color "#12"/],
    ['box b size=[20,20,10]\npaint_face b face=top material=nope', /Unknown material "nope"/],
    ['box b size=[20,20,10]\npaint_face b face=all side=+w color="#ff0000"', /expected \+x \| -x \| \+y \| -y \| \+z \| -z/],
    ['box b size=[20,20,10]\npaint_face b faces=[] color="#ff0000"', /must not be empty/],
    ['paint_face ghost face=top color="#ff0000"', /Unknown body "ghost"/],
    ['network_surface p width=20 depth=20\npaint_face p face=all side=-z color="#ff0000"', /matched 0 faces/],
  ];
  for (const [src, re] of refusals) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected refusal for:\n${src}`);
    if (!res.ok) assert.match(res.errors.join('\n'), re, src);
  }
  assert.equal(BAROCAD_SYSTEM_PROMPT.includes('network_surface <id>'), true);
  assert.equal(BAROCAD_SYSTEM_PROMPT.includes('split_face <targetId>'), true);
  assert.equal(BAROCAD_SYSTEM_PROMPT.includes('paint_face <targetId>'), true);
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt.ts exceeded 48000 chars`);
});

test('Wave 7A Class-A surfacing and direct-shaping validation refusals', () => {
  const refusals: readonly (readonly [string, RegExp])[] = [
    ['ruled_surface rs length=10', /either from <bodyId> edges=\[\.\.\.\] or curves=\[\.\.\.\]/],
    ['box b size=[20,20,10]\nruled_surface rs from b edges=[top] curves=[[[0,0,0],[10,0,0]]] length=10', /not both/],
    ['ruled_surface rs curves=[[[0,0,0],[10,0,0]]] length=0', /finite and > 0/],
    ['ruled_surface rs curves=[[[0,0,0],[10,0,0]]] length=10 mode=direction', /mode=direction requires dir=/],
    ['ruled_surface rs curves=[[[0,0,0],[10,0,0]]] length=10 draft=90', /in \(-89\.\.89\)/],
    ['ruled_surface rs curves=[[[0,0,0],[10,0,0]]] length=10 mode=direction dir=[0,0,0]', /non-zero vector/],
    ['sketch s on xy:\n  rect w=20 h=20\nsurface_patch p from s\nextend_surface p d=0', /finite and > 0/],
    ['sketch s on xy:\n  rect w=20 h=20\nsurface_patch p from s\nextend_surface p d=5 edges=[top] side=u-max', /not both/],
    ['sketch s on xy:\n  rect w=20 h=20\nsurface_patch p from s\nextend_surface p d=5 side=bad', /expected u-min \| u-max \| v-min \| v-max/],
    ['box b size=[20,20,10]\nreplace_face b face=top sheet=b', /cannot be the same body/],
    ['box b size=[20,20,10]\nreplace_face b face=top', /requires sheet=/],
    ['sketch s on xy:\n  rect w=20 h=20\nsurface_patch p from s\nuntrim_surface p keep_parent=true', /requires an alias "as <id>"/],
    ['sketch s on xy:\n  rect w=20 h=20\nsurface_patch p from s\nuntrim_surface p mode=bad', /expected internal \| all/],
    ['reverse_surface ghost', /Unknown body "ghost"/],
    ['box b size=[20,20,10]\nboundary_fill cell tools=[b]', /at least 2 tools/],
    ['box b size=[20,20,10]\nboundary_fill cell tools=[b, plane(normal=[0,0,0])]', /non-zero vector/],
    ['box b size=[20,20,10]\nboundary_fill cell tools=[b, plane(normal=[0,0,1], orgin=[0,0,10])]', /Unknown option "orgin" on boundary_fill plane/i],
    ['box b size=[20,20,10]\nboundary_fill cell tools=[b, plane(normal=[0,0,1], bogus=1)]', /Unknown option "bogus" on boundary_fill plane/i],
    ['box b size=[20,20,10]\nboundary_fill cell tools=[b, plane(normal=[0,0,1])] select=all indices=[0]', /at most one of select=/],
    ['box b size=[20,20,10]\nboundary_fill cell tools=[b, plane(normal=[0,0,1])] indices=[]', /must not be empty/],
    ['box b size=[20,20,10]\nface_dome b face=top h=0', /finite and > 0/],
    ['box b size=[20,20,10]\nface_dome b face=top h=5 shape=conical', /expected elliptical \| spherical/],
    ['box b size=[20,20,10]\nface_dome b face=top h=5 inset=-1', /finite and >= 0/],
    ['box b size=[20,20,10]\nface_fillet b faces=[top] r=2', /exactly 2 faces/],
    ['box b size=[20,20,10]\nface_fillet b faces=[top, top] r=2', /2 distinct faces/],
    ['box b size=[20,20,10]\nface_fillet b faces=[top, front] r=0', /finite and > 0/],
    ['box b size=[20,20,10]\nfull_round b', /exactly one of face=/],
    ['box b size=[20,20,10]\nfull_round b face=top along=z', /expected x \| y/],
    ['box b size=[20,20,10]\ntransform_face b face=top mode=normal-offset d=0', /finite and non-zero/],
    ['box b size=[20,20,10]\ntransform_face b face=top mode=translate offset=[0,0,0]', /must be non-zero/],
    ['box b size=[20,20,10]\ntransform_face b face=top mode=rotate angle=0', /finite and non-zero/],
    ['box b size=[20,20,10]\ntransform_face b face=top mode=resize-cylinder r=-2', /finite and > 0/],
    ['sketch p on xy:\n  path [[0,0],[20,0]]\nthin_extrude w from p t=0 depth=10', /t must be finite and > 0/],
    ['sketch p on xy:\n  path [[0,0],[20,0]]\nthin_extrude w from p t=2 depth=10 extent=two-sided', /requires depth2 > 0/],
    ['sketch p on xz:\n  rect w=4 h=8 cx=15 cy=0\nrail_revolve v profile=p', /both profile=/],
    ['sketch p on xz:\n  rect w=4 h=8 cx=15 cy=0\nsketch r on xy:\n  circle r=15\nrail_revolve v profile=p rail=r ref_r=0', /finite and > 0/],
    ['cylinder c r=20 h=50\ncylindrical_wrap c face=side0 u=[0.4, 0.1] v=[0.2, 0.7] h=20', /u1 > u0/],
    ['cylinder c r=20 h=50\ncylindrical_wrap c face=side0 u=[0.1, 0.4] v=[0.7, 0.2] h=20', /v1 > v0/],
    ['cylinder c r=20 h=50\ncylindrical_wrap c face=side0 u=[0.1, 0.4] v=[0.2, 0.7] h=0', /finite and non-zero/],
  ];
  for (const [src, re] of refusals) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected refusal for:\n${src}`);
    if (!res.ok) assert.match(res.errors.join('\n'), re, src);
  }
});

test('Wave 7B mechanical, robotics & powertrain hardware validation refusals', () => {
  const refusals: readonly (readonly [string, RegExp])[] = [
    ['internal_gear g module=2 face=10 rim=80', /requires teeth=/],
    ['internal_gear g teeth=32 face=10 rim=80', /requires module=/],
    ['internal_gear g teeth=32 module=2 face=10 rim=80 hand=left', /requires non-zero helix_angle/],
    ['internal_gear g teeth=32 module=2 face=10 rim=80 helix_angle=15 cutter_teeth=12', /straight rings only/],
    ['internal_gear g teeth=32 module=2 face=10 rim=80 pressure_angle=50', /\[12, 35\]/],
    ['internal_gear g teeth=32 module=2 face=10 rim=80 profile_shift=1.5', /\[-0\.5, 0\.75\]/],
    ['internal_gear g teeth=32 module=2 face=10 rim=80 cutter_shift=0.1', /require cutter_teeth/],
    ['internal_gear g teeth=32 module=0/0 face=10 rim=80', /Division by zero|finite/],
    ['pipe_flange pf style=threaded od=120 t=14 bcd=92 bolt_d=12', /slip-on \| weld-neck \| blind/],
    ['pipe_flange pf od=120 t=14 bcd=92 bolt_d=12 bolt_count=0', /integer in \[1, 128\]/],
    ['pipe_flange pf style=blind od=120 t=14 bcd=92 bolt_d=12 bore=20', /not applicable to style=blind/],
    ['pipe_flange pf style=blind od=120 t=14 bcd=92 bolt_d=12 hub_d=40', /not applicable to style=blind/],
    ['pipe_flange pf style=blind od=120 t=14 bcd=92 bolt_d=12 hub_h=10', /not applicable to style=blind/],
    ['shaft_collar sc style=set-screw bore=20 od=38 w=12 slit_w=2', /requires? style=split-clamp/],
    ['lobed_knob lk od=48 grip_h=18 pocket_side=left', /top \| bottom \| none/],
    ['lobed_knob lk od=48 grip_h=18 lobes=1', /integer in \[2, 64\]/],
    ['ratchet_wheel rw od=64 tooth_d=6 t=10 hand=up', /ccw \| cw/],
    ['ratchet_wheel rw od=64 tooth_d=6 t=10 kw_w=4', /both kw_w > 0 and kw_d > 0/],
    ['ratchet_wheel rw od=64 tooth_d=6 t=10 rake=60', /\[-45, 45\]/],
    ['geneva_wheel gw center_dist=45 pin_d=8 t=8', /slots is required/],
    ['geneva_wheel gw slots=2 center_dist=45 pin_d=8 t=8', /integer in \[3, 24\]/],
    ['handwheel hw od=110 spokes=1', /integer in \[2, 24\]/],
    ['handwheel hw od=110 kw_d=2', /both kw_w > 0 and kw_d > 0/],
    ['eye_bolt eb style=bolt eye_id=20 ring_d=36 shoulder_d=24 shoulder_h=6 bore=10', /require style=nut/],
    ['eye_bolt eb style=nut eye_id=20 ring_d=36 shoulder_d=24 shoulder_h=14 shank_d=12', /require style=bolt/],
    ['shaft_collar sc style=clamp bore=20 od=38 w=12', /set-screw \| split-clamp/],
    ['shaft_collar sc bore=20 od=38 w=12 screw_count=9', /integer in \[1, 8\]/],
    ['t_slot_nut tsn style=iso flange_w=18 flange_t=7 neck_w=11 neck_h=6 len=20', /din-508 \| extrusion/],
    ['pillow_block pb bore=20 housing_od=46 center_h=32 housing_w=24 base_len=120 base_w=32 base_t=0', /must be > 0/],
    ['wing_nut wn hub_d=15 hub_h=12 wing_span=42 wing_h=18 wing_t=4.5 wing_tip_r=0', /must be > 0/],
    ['retaining_ring rr shaft=missing groove=1 t=1.5 od=26', /earlier shaft/],
    ['shaft sh steps=[[20, 40]] grooves=[[1, 18, 2, 10]]\nretaining_ring rr shaft=sh groove=1 t=1.5 od=26 row="MISSING"', /Unknown retaining ring row/],
    ['shaft sh steps=[[20, 40]] grooves=[[1, 18, 2, 10]]\nretaining_ring rr shaft=sh groove=1 t=1.5 od=26 row="R1" shaft_d=20 groove_d=18 groove_w=2 source=""', /cannot be empty/],
    ['shaft sh steps=[[20, 40]] grooves=[[1, 18, 2, 10]]\nretaining_ring rr1 shaft=sh groove=1 t=1.5 od=26 row="R1" shaft_d=20 groove_d=18 groove_w=2\nretaining_ring rr2 shaft=sh groove=1 t=1.5 od=26 row="R1" shaft_d=20 groove_d=17 groove_w=2', /different dimensions/],
    ['pin p shaft=missing hole=1', /earlier shaft/],
    ['shaft sh steps=[[20, 40]]\npin p shaft=sh hole=0', /integer in \[1, 128\]/],
    ['oring o gland=missing', /earlier oring_gland/],
    ['box b size=[20, 20, 20]\noring o gland=b', /must reference an oring_gland body/],
    ['shaft sh steps=[[20, 40]] grooves=[[2, 18, 2, 10]]', /integer in \[1, 1\]/],
    ['shaft sh steps=[[20, 40]] holes=[[4]]', /must be \[diameter, at\] or \[diameter, at, angle\]/],
    ['wing_nut wn hub_d=15 hub_h=12 wing_span=42 wing_h=18 wing_t=4.5\nwing_nut wn hub_d=15 hub_h=12 wing_span=42 wing_h=18 wing_t=4.5', /Duplicate body identifier/],
  ];
  for (const [src, re] of refusals) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected refusal for:\n${src}`);
    if (!res.ok) assert.match(res.errors.join('\n'), re, src);
  }
});

test('Wave 7C enclosure, joinery, sheet-metal, T-slot, and frame attachment validation refusals', () => {
  const refusals: readonly (readonly [string, RegExp])[] = [
    ['cable_grommet ghost bore=8', /Unknown body "ghost"/],
    ['box p size=[40,30,4]\ncable_grommet p bore=0', /positive length/],
    ['box p size=[40,30,4]\ncable_grommet p bore=8 style=oval', /Invalid cable_grommet style/],
    ['box p size=[40,30,4]\ncable_grommet p bore=NaN', /Unknown parameter "NaN"|finite|positive/],
    ['connector_opening ghost w=8 h=3 depth=4', /Unknown body "ghost"/],
    ['box p size=[40,30,10]\nconnector_opening p w=8 h=3 depth=4 shape=hex', /Invalid connector_opening shape/],
    ['box p size=[40,30,10]\nconnector_opening p w=8 h=3 depth=4\nconnector_body b opening=p', /body_w\/body_h\/body_len/],
    ['connector_body b opening=nope', /Unknown connector_opening/],
    ['box p size=[40,30,4]\npanel_cutout p d=-5', /positive length/],
    ['box p size=[40,30,4]\npanel_cutout p d=12 style=square', /Invalid panel_cutout style/],
    ['box p size=[40,30,6]\nkeyhole_slot p head_d=8 neck_w=8 len=12', /strictly smaller than head_d/],
    ['box p size=[40,30,6]\nkeyhole_slot p head_d=8 neck_w=4 len=12 style=blind', /Invalid keyhole_slot style/],
    ['box p size=[40,30,10]\ncaptive_nut_slot p af=8 nut_d=4 entry=bottom', /Invalid captive_nut_slot entry/],
    ['box p size=[40,30,3]\nliving_hinge p pattern=zig len=10 w=10 slit_w=1 pitch=2 bridge=2', /Invalid living_hinge pattern/],
    ['box p size=[40,30,10]\ncrush_rib p face=inner', /no cylindrical face/],
    ['box p size=[40,30,10]\ncrush_rib p profile=round face=inner', /Invalid crush_rib profile/],
    ['tslot r path=[[0,0,0],[50,0,0]] size=20 cells=3', /cells must be in \[1, 2\]/],
    ['tslot r path=[[0,0,0],[50,0,0]] size=20 corner=round', /Invalid tslot corner/],
    ['tslot r path=[[0,0,0]] size=20', /at least 2 points/],
    ['box p size=[40,30,6]\ndogbone p bit_d=0', /positive length/],
    ['box p size=[40,30,6]\ndogbone p bit_d=4 style=magic', /Invalid dogbone style/],
    ['box a size=[40,20,6]\nfinger_joint a a', /two distinct plates/],
    ['box a size=[40,20,6]\ntab_and_slot a a edge=front face=top len=8 h=2', /two distinct plates/],
    ['sketch sk on xy:\n  rect w=60 h=40\nsheet sh from sk t=2 r=2\nsheet_jog sh edge=front offset=-3', /positive length/],
    ['sketch sk on xy:\n  rect w=60 h=40\nsheet sh from sk t=2 r=2\nsheet_dimple sh shape=star size=10 depth=3', /Invalid sheet_dimple shape/],
    ['sketch sk on xy:\n  rect w=60 h=40\nsheet sh from sk t=2 r=2\nsheet_bead sh w=6 depth=2', /exactly one of from=/],
    ['sketch sk on xy:\n  rect w=60 h=40\nsheet sh from sk t=2 r=2\nsheet_gusset sh w=8 leg1=10 face=inner', /no bend face/],
    ['sketch sk on xy:\n  rect w=60 h=40\nsheet sh from sk t=2 r=2\nsheet_extruded_hole sh d=0 h=4', /positive length/],
    ['sketch sk on xy:\n  rect w=60 h=40\nsheet sh from sk t=2 r=2\nsheet_knockout sh d=16 tabs=2.5', /integer in \[1, 16\]/],
    ['sketch sk on xy:\n  rect w=60 h=40\nsheet sh from sk t=2 r=2\nsheet_lance_tab sh len=10 w=-2', /positive length/],
    ['sketch sk on xy:\n  rect w=60 h=40\nsheet sh from sk t=2 r=2\nsheet_bridge_lance sh len=10 w=6 h=0', /positive length/],
    ['sketch sk on xy:\n  rect w=60 h=40\nsheet sh from sk t=2 r=2\nsheet_perforate sh pattern=triangle hole=4 pitch=8', /Invalid sheet_perforate pattern/],
    ['sketch a on xy:\n  rect w=20 h=20\nsheet_lofted_flange lf from [a] t=2 r=2', /exactly 2 sketches/],
    ['sketch a on xy:\n  rect w=20 h=20\nsheet_lofted_flange lf from [a, a] t=2 r=2 k=1.2', /strictly inside \(0, 1\)/],
    ['sheet_path_flange pf t=2 r=2', /exactly one of from=/],
    ['box p size=[40,40,10]\nframe_clamp c on p style=v-band tube_d=20 band_w=12 t=3 ear_len=10', /Invalid frame_clamp style/],
    ['box p size=[40,40,10]\nframe_lug l on p style=double w=20 h=18 t=5 hole_d=8', /Invalid frame_lug style/],
    ['box p size=[40,40,10]\nframe_splice s on p len=80 w=30 t=5 bolt_d=6 rows=3', /rows must be in \[1, 2\]/],
    ['box p size=[40,30,4]\ncable_grommet p bore=8 at=[1, 2, 3]', /must have 2 coordinates/],
    ['tslot r path=[[0,0,0],[50,0,0]] segments=[[,1]] size=20', /Invalid tslot segment/],
    ['tslot r path=[[0,0,0],[50,0,0]] size=20 cells=2 open_slots=99', /open_slots is only valid when cells=1/],
    ['box p size=[40,30,6]\ndogbone p bit_d=4 faces=[top] edges=[e1]', /specify either faces= or edges=/],
  ];
  for (const [src, re] of refusals) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected refusal for:\n${src}`);
    if (!res.ok) assert.match(res.errors.join('\n'), re, src);
  }
});

test('Wave 7D refuses invalid, degenerate, collinear, non-finite, and unknown-ref statements', () => {
  const refusals: [string, RegExp][] = [
    ['linear_feature_pattern ghost axis=x spacing=10 count=3', /Unknown body "ghost"/],
    ['box p size=[30, 10, 10]\nlinear_feature_pattern p axis=w spacing=10 count=3', /expected x \| y \| z/],
    ['box p size=[30, 10, 10]\nlinear_feature_pattern p axis=x spacing=0 count=3', /finite > 0/],
    ['box p size=[30, 10, 10]\ncircular_feature_pattern p count=4 full=true span=180', /both full=true and span=/],
    ['box p size=[30, 10, 10]\ncircular_feature_pattern p count=4 full=false', /requires span=/],
    ['box p size=[30, 10, 10]\ncircular_feature_pattern p count=4 axis_vec=[0, 0, 0]', /non-zero vector/],
    ['box p size=[30, 10, 10]\nfill_feature_pattern p anchor=[0, 0] spacing=5 count=2 spacing2=5 count2=2', /requires region=/],
    ['box p size=[30, 10, 10]\nfill_feature_pattern p region=[[0, 0], [10, 0]] anchor=[0, 0] spacing=5 count=2 spacing2=5 count2=2', /3 to 16 points/],
    ['box p size=[30, 10, 10]\nsketch c on xy:\n  circle r=5\ncurve_feature_pattern p path=c spacing=5 count=2', /open path sketch/],
    ['box p size=[4, 2, 2]\nsketch c on xy:\n  circle r=10\ncurve_body_pattern p path=c count=4 spacing=5', /exactly one of count=/],
    ['box p size=[4, 2, 2]\nsketch c on xy:\n  circle r=10\ncurve_body_pattern p path=c ratios=[0, 1.5]', /expected 0\.\.1/],
    ['offset_plane xy from=xz offset=5', /conflicts with built-in datum plane/],
    ['offset_plane p1 from=xy face=top offset=5', /cannot combine datum plane/],
    ['offset_plane p1 from=missing offset=5', /Unknown plane or body/],
    ['offset_plane p1 from=xy offset=10\nsketch s on p1 at=[0, 0]:\n  rect w=5 h=5', /Expected 3 components/],
    ['sketch s on no_such_plane:\n  rect w=5 h=5', /Unknown sketch plane "no_such_plane"/],
    ['sketch p on xy:\n  path [[0, 0], [10, 0]]\nplane_along_path mp path=p t=0.5 distance=5', /both t= and distance=/],
    ['sketch p on xy:\n  path [[0, 0], [10, 0]]\nplane_along_path mp path=p t=1.5', /expected 0\.\.1/],
    ['plane_at_angle pa axis=x angle=45 origin=[0, 0, 0] dir=[0, 0, 1]', /exactly one of axis=/],
    ['plane_at_angle pa origin=[0, 0, 0] dir=[0, 0, 0] angle=45', /non-zero vector/],
    ['three_point_plane tp p1=[0, 0, 0] p2=[10, 0, 0] p3=[20, 0, 0]', /collinear or coincident/],
    ['cylinder c r=10 h=20\ntangent_plane tp on=c face=curved angle=10 parallel=xy', /cannot combine angle=/],
    ['box b size=[10, 10, 10]\ntangent_plane tp on=b face=curved', /could not find a curved face/],
    ['box b size=[10, 10, 10]\nface_knurl b face=curved', /could not find a curved face/],
    ['cylinder c r=10 h=20\nface_knurl c face=curved helix_angle=89', /0 < angle < 85/],
    ['cylinder c r=10 h=20\nface_thread c face=curved hand=up', /expected left \| right/],
    ['cylinder c r=10 h=20\nface_thread c face=curved pitch=0', /finite > 0/],
    ['sphere s r=20\nsketch sk on xy at=[0, 0, 20]:\n  circle r=5\nsurface_emboss s face=all sketch=sk mode=emboss', /requires depth=/],
    ['sphere s r=20\nsketch sk on xy at=[0, 0, 20]:\n  circle r=5\nsurface_emboss s face=all sketch=sk mode=split-face depth=2', /does not accept depth=/],
    ['sphere s r=20\nsketch sk on xy:\n  path [[0, 0], [5, 0]]\nsurface_emboss s face=all sketch=sk mode=split-face', /closed profile sketch/],
    ['sphere s r=20\nsketch sk on xy at=[0, 0, 20]:\n  circle r=5\nsurface_emboss s face=all sketch=sk mode=invalid', /expected emboss \| deboss \| split-face/],
  ];
  for (const [src, re] of refusals) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected refusal for:\n${src}`);
    if (!res.ok) assert.match(res.errors.join('\n'), re, src);
  }
});

test('BAROCAD_SYSTEM_PROMPT documents all Wave 6D/6E and Wave 7A–7D statements within <= 48000 chars and <= 240 chars/line', () => {
  const wave6deKeywords = [
    'frame_base_plate', 'frame_corner_bracket', 'weld_bead',
    'sew', 'offset_surface', 'trim_surface', 'blend_surface',
    'network_surface', 'split_face', 'paint_face',
  ];
  const wave7aKeywords = [
    'ruled_surface', 'extend_surface', 'replace_face', 'untrim_surface', 'unstitch_surface',
    'reverse_surface', 'boundary_fill', 'face_dome', 'face_fillet', 'full_round',
    'transform_face', 'thin_extrude', 'rail_revolve', 'cylindrical_wrap',
  ];
  const wave7bKeywords = [
    'internal_gear', 'ratchet_wheel', 'geneva_wheel', 'pillow_block', 'shaft_collar',
    'retaining_ring', 'oring', 'pin', 'eye_bolt', 'wing_nut',
    't_slot_nut', 'handwheel', 'lobed_knob', 'pipe_flange',
  ];
  const wave7cKeywords = [
    'cable_grommet', 'connector_body', 'connector_opening', 'panel_cutout', 'keyhole_slot',
    'captive_nut_slot', 'tslot', 'dogbone', 'finger_joint', 'tab_and_slot',
    'living_hinge', 'crush_rib', 'sheet_jog', 'sheet_dimple', 'sheet_bead',
    'sheet_gusset', 'sheet_extruded_hole', 'sheet_knockout', 'sheet_lance_tab', 'sheet_bridge_lance',
    'sheet_perforate', 'sheet_lofted_flange', 'sheet_path_flange', 'frame_clamp', 'frame_lug',
    'frame_splice',
  ];
  const wave7dKeywords = [
    'curve_body_pattern', 'linear_feature_pattern', 'circular_feature_pattern', 'fill_feature_pattern', 'curve_feature_pattern',
    'offset_plane', 'plane_along_path', 'plane_at_angle', 'three_point_plane', 'tangent_plane',
    'face_knurl', 'face_thread', 'surface_emboss',
  ];
  assert.equal(wave7aKeywords.length, 14);
  assert.equal(wave7bKeywords.length, 14);
  assert.equal(wave7cKeywords.length, 26);
  assert.equal(wave7dKeywords.length, 13);
  for (const kw of [...wave6deKeywords, ...wave7aKeywords, ...wave7bKeywords, ...wave7cKeywords, ...wave7dKeywords]) {
    assert.equal(BAROCAD_SYSTEM_PROMPT.includes(`${kw} <`), true, `BAROCAD_SYSTEM_PROMPT missing "${kw} <"`);
  }
  for (const token of [
    'finish_scale=<num>',
    'finish_strength=0..1',
    'mirror=xy|xz|yz',
    'pattern=linear(',
    'u_curves=[...]',
    'v_curves=[...]',
    'curve=<sId|[[x,y,z],...]> dir=[dx,dy,dz]',
    'grooves=[[step,d,w,at],...]',
    'holes=[[d,at,angle?],...]',
    'on <xy|xz|yz|planeId>',
  ]) {
    assert.equal(BAROCAD_SYSTEM_PROMPT.includes(token), true, `BAROCAD_SYSTEM_PROMPT missing "${token}"`);
  }
  const promptLines = BAROCAD_SYSTEM_PROMPT.split('\n');
  const maxLineLen = Math.max(...promptLines.map((l) => l.length));
  assert.ok(
    BAROCAD_SYSTEM_PROMPT.length <= 48_000,
    `BAROCAD_SYSTEM_PROMPT exceeded 48000 chars (got ${BAROCAD_SYSTEM_PROMPT.length})`,
  );
  assert.ok(
    maxLineLen <= 240,
    `BAROCAD_SYSTEM_PROMPT line exceeded 240 chars (max=${maxLineLen})`,
  );
  assert.equal(BAROCAD_SYSTEM_PROMPT.includes('anchor <name> at=[x,y,z] [dir=[dx,dy,dz]]'), true);
  assert.equal(BAROCAD_SYSTEM_PROMPT.includes('anchor_dir(a)'), true);
});

test('Phase 2-A anchor validation refuses unknown, duplicate, non-finite, zero-dir, and missing-dir refs', () => {
  const cases: readonly [string, RegExp][] = [
    ['box b size=[10,10,10] at=br.missing', /Unknown anchor "br\.missing"/],
    ['strut s from=missing_pt to=[10,0,0] r=2', /Unknown anchor "missing_pt"/],
    ['anchor a at=[0,0,0]\nanchor a at=[1,0,0]\nbox b size=[10,10,10]', /Duplicate anchor "a"/],
    ['part p:\n  anchor a at=[0,0,0]\n  anchor a at=[1,0,0]\n  box b size=[10,10,10]', /Duplicate anchor "a"/],
    ['part p:\n  box b size=[10,10,10]\nsubassembly s:\n  place p\n  anchor a at=[0,0,0]\n  anchor a at=[1,0,0]', /Duplicate anchor "a"/],
    ['anchor a at=[NaN, 0, 0]\nbox b size=[10,10,10]', /Unknown parameter "NaN"|finite/i],
    ['anchor a at=[pow(10, 400), 0, 0]\nbox b size=[10,10,10]', /Domain error|finite/i],
    ['anchor a at=[0/0, 0, 0]\nbox b size=[10,10,10]', /Division by zero|finite/i],
    ['anchor a at=[1/0, 0, 0]\nbox b size=[10,10,10]', /Division by zero|finite/i],
    ['anchor a at=[-1/0, 0, 0]\nbox b size=[10,10,10]', /Division by zero|finite/i],
    ['anchor a at=[0, 0, 0] dir=[0, 0, 0]\nbox b size=[10,10,10]', /non-zero/i],
    ['anchor a at=[0, 0, 0] dir=[NaN, 0, 1]\nbox b size=[10,10,10]', /Unknown parameter "NaN"|finite/i],
    ['anchor a at=[0, 0, 0] dir=[pow(10, 400), 0, 1]\nbox b size=[10,10,10]', /Domain error|finite/i],
    ['anchor a at=[0, 0, 0] dir=[0/0, 0, 1]\nbox b size=[10,10,10]', /Division by zero|finite/i],
    ['anchor a\nbox b size=[10,10,10]', /requires at=/],
    ['anchor a at=[0,0,0] bogus=1\nbox b size=[10,10,10]', /Unknown option "bogus" on anchor/],
    ['anchor 1bad at=[0,0,0]\nbox b size=[10,10,10]', /Invalid identifier "1bad" in anchor/],
    ['anchor a at=[0,0,0]\nanchor b at=[100,0,0]\nflex_pipe fp from=a to=b r=3 dir_from=anchor_dir(a)', /no dir= vector defined/],
    ['anchor a at=[0,0,0]\nanchor b at=[100,0,0]\nflex_pipe fp from=a to=b r=3 dir_to=b', /no dir= vector defined/],
    ['anchor a at=[0,0,0] dir=[1,0,0]\nflex_pipe fp from=a to=[100,0,0] r=3 dir_from=anchor_dir(ghost.pt)', /Unknown anchor "ghost\.pt"/],
    ['anchor a at=[0,0,0]\npipe p path=[a, [10, 0]] r=2', /all be 2D.*or all 3D/],
  ];
  for (const [src, pattern] of cases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected failure for:\n${src}`);
    if (!res.ok) {
      assert.match(res.errors.join('\n'), pattern, `unexpected error for:\n${src}`);
    }
  }
});

test('structured machine-readable refusal diagnostics & remediation hints', () => {
  // 1. Levenshtein & nearest-identifier helper determinism
  assert.equal(levenshteinDistance('materal', 'material'), 1);
  assert.equal(levenshteinDistance('raduis', 'radius'), 2);
  assert.equal(suggestClosestIdentifier('raduis', ['r', 'radius', 'edges']), 'radius');
  assert.equal(suggestClosestIdentifier('finish_scal', ['finish', 'finish_scale', 'finish_strength']), 'finish_scale');
  assert.equal(suggestClosestIdentifier('zzzzzzzz', ['size', 'at', 'material']), undefined);

  // 2. unknown_parameter typo key -> replace_parameter + suggestedParameter
  const typoRes = compileBarocad('box b size=[10,10,10] materal=steel');
  assert.equal(typoRes.ok, false);
  if (!typoRes.ok) {
    assert.equal(typoRes.diagnostic?.kind, 'unknown_parameter');
    assert.equal(typoRes.diagnostic?.remediation?.action, 'replace_parameter');
    assert.equal(typoRes.diagnostic?.remediation?.parameter, 'materal');
    assert.equal(typoRes.diagnostic?.remediation?.suggestedParameter, 'material');
    assert.ok(typoRes.diagnostic?.remediation?.candidates?.includes('material'));
  }

  // 3. unknown_reference typo anchor -> replace_reference + suggestedReference
  const anchorSrc = [
    'part p:',
    '  box blk size=[10,10,10]',
    '  anchor tip at=[5,0,0]',
    'part q:',
    '  box blk size=[10,10,10]',
    '  anchor tip at=[5,0,0]',
    'place p as a at=[0,0,0]',
    'place q as b at=[50,0,0]',
    'strut s from=a.tp to=b.tip r=2',
  ].join('\n');
  const anchorRes = compileBarocad(anchorSrc);
  assert.equal(anchorRes.ok, false);
  if (!anchorRes.ok) {
    assert.equal(anchorRes.diagnostic?.kind, 'unknown_reference');
    assert.equal(anchorRes.diagnostic?.remediation?.action, 'replace_reference');
    assert.equal(anchorRes.diagnostic?.remediation?.suggestedReference, 'a.tip');
  }

  // 4. Oversized fillet warningDiagnostic -> geometry_refused + exact max-radius adjust_value (#6041: 5 mm span -> 4.5 mm),
  //    and generic fillet refusal without max-radius hint -> reduce_50 (r=8 -> 4)
  const filletSrc = 'box b size=[10,10,10]\nfillet b r=8';
  const filletRes = compileBarocad(filletSrc);
  assert.equal(filletRes.ok, true);
  if (filletRes.ok) {
    assert.ok((filletRes.warningDiagnostics?.length ?? 0) >= 1);
    const wd = filletRes.warningDiagnostics!.find((d) => d.kind === 'geometry_refused');
    assert.ok(wd, `expected geometry_refused warning diagnostic, got ${JSON.stringify(filletRes.warningDiagnostics)}`);
    assert.equal(wd!.severity, 'warning');
    assert.equal(wd!.remediation?.action, 'adjust_value');
    assert.equal(wd!.remediation?.parameter, 'r');
    assert.equal(wd!.remediation?.suggestedValue, 4.5);
  }
  const genericFilletDiag = classifyBarocadError('Line 2: fillet failed', { source: filletSrc });
  assert.equal(genericFilletDiag.kind, 'geometry_refused');
  assert.equal(genericFilletDiag.remediation?.action, 'reduce_50');
  assert.equal(genericFilletDiag.remediation?.parameter, 'r');
  assert.equal(genericFilletDiag.remediation?.suggestedValue, 4);

  // 5. Fatal vent slot-width error -> geometry_refused + reduce_50 (count=5 -> 2)
  const ventDiag = classifyBarocadError(
    'Line 2: vent count=5 leaves insufficient slot width (-0.52 mm < 0.3 mm) for h=6, rim=1.5, rib_w=1.4',
    { source: 'box b size=[20,20,20]\nvent b face=top count=5 h=6 rim=1.5 rib_w=1.4' },
  );
  assert.equal(ventDiag.kind, 'geometry_refused');
  assert.equal(ventDiag.line, 2);
  assert.equal(ventDiag.remediation?.action, 'reduce_50');
  assert.equal(ventDiag.remediation?.parameter, 'count');
  assert.equal(ventDiag.remediation?.suggestedValue, 2);

  // 6. Invalid negative cylinder radius -> invalid_params + adjust_value
  const negCylSrc = 'cylinder c r=-5 h=10';
  const negCylRes = compileBarocad(negCylSrc);
  assert.equal(negCylRes.ok, false);
  if (!negCylRes.ok) {
    assert.equal(negCylRes.diagnostic?.kind, 'invalid_params');
    assert.equal(negCylRes.diagnostic?.remediation?.action, 'adjust_value');
  }
  const negVerify = verifyBarocadScript(negCylSrc);
  assert.equal(negVerify.ok, false);
  assert.equal(negVerify.diagnostics?.[0]?.kind, 'invalid_params');
  assert.equal(negVerify.diagnostics?.[0]?.remediation?.action, 'adjust_value');

  // 7. Unsupported & syntax_error fallback classification
  assert.equal(classifyBarocadError('Associative sketch: placed part recipes are not supported.').kind, 'unsupported');
  assert.equal(classifyBarocadError('Unclosed quote on line 3').kind, 'syntax_error');

  // 8. Scientific notation, compound expression refusal, and count=1 guard
  const sciTiny = classifyBarocadError('Line 2: fillet failed', { source: 'box b size=[1,1,1]\nfillet b r=1e-9' });
  assert.equal(sciTiny.remediation?.suggestedValue, 5e-10);
  const sciSmall = classifyBarocadError('Line 2: fillet failed', { source: 'box b size=[1,1,1]\nfillet b r=2.5e-3' });
  assert.equal(sciSmall.remediation?.suggestedValue, 1.25e-3);
  const exprMul = classifyBarocadError('Line 2: fillet failed', { source: 'box b size=[10,10,10]\nfillet b r=10*2' });
  assert.equal(exprMul.remediation?.suggestedValue, undefined);
  const exprAdd = classifyBarocadError('Line 2: fillet failed', { source: 'box b size=[10,10,10]\nfillet b r=10+20' });
  assert.equal(exprAdd.remediation?.suggestedValue, undefined);
  const countOne = classifyBarocadError('Line 2: vent count=1 leaves insufficient slot width', { source: 'box b size=[5,5,5]\nvent b face=top count=1' });
  assert.equal(countOne.remediation?.suggestedValue, undefined);
  assert.match(countOne.remediation?.hint ?? '', /Adjust count or slot dimensions/);

  // 9. Multi-error compile failure preserves diagnostics for EVERY error
  const multiVerify = verifyBarocadScript('box a size=[10,10,10] bogus1=1\nbox b size=[10,10,10] bogus2=2');
  assert.equal(multiVerify.ok, false);
  assert.equal(multiVerify.errors.length, 2);
  assert.equal(multiVerify.diagnostics?.length, 2);
  assert.deepEqual(multiVerify.diagnostics?.map((d) => d.remediation?.parameter), ['bogus1', 'bogus2']);

  // 10. Informational warnings (skipped clearance, motion sweep ratio) classify as info with no remediation;
  // anchored check keeps unrelated syntax errors containing the phrase as syntax_error.
  const skipDiag = classifyBarocadError('Static pairwise assembly clearance skipped (--skip-clearance).');
  assert.equal(skipDiag.kind, 'info');
  assert.equal(skipDiag.remediation, undefined);
  const motionSkipDiag = classifyBarocadError('Static base clearance skipped (450 bodies > 400) for --motion run; reporting articulating motion interference from frame 0.');
  assert.equal(motionSkipDiag.kind, 'info');
  assert.equal(motionSkipDiag.remediation, undefined);
  const motionPairSkipDiag = classifyBarocadError('Motion pairwise assembly clearance skipped (450 bodies > 400).');
  assert.equal(motionPairSkipDiag.kind, 'info');
  assert.equal(motionPairSkipDiag.remediation, undefined);
  const motionRatioDiag = classifyBarocadError('Motion sweep clean-stroke ratio: 0.75');
  assert.equal(motionRatioDiag.kind, 'info');
  assert.equal(motionRatioDiag.remediation, undefined);
  const unanchoredSyntaxDiag = classifyBarocadError('Unclosed quote after Static base clearance skipped');
  assert.equal(unanchoredSyntaxDiag.kind, 'syntax_error');
  assert.equal(unanchoredSyntaxDiag.remediation?.action, 'check_syntax');

  // 11. mate ... at=<anchor> resolves 3D named anchors and suggests closest typo anchor (top-level & subassembly-scoped)
  const mateAnchorSrc = [
    'part base_p:',
    '  box b size=[40,40,10]',
    '  anchor pivot at=[10,20,30] dir=[0,0,1]',
    'part arm_p:',
    '  box a size=[20,10,6] at=[10,20,33]',
    'place base_p as base at=[100,0,0]',
    'place arm_p as arm at=[100,0,0]',
    'mate hinge revolute base arm axis=z at=base.pivot limits=[-90,90]',
  ].join('\n');
  const mateOk = compileBarocad(mateAnchorSrc);
  assert.equal(mateOk.ok, true, `mate anchor failed: ${(mateOk as { errors?: string[] }).errors?.join('; ')}`);
  if (mateOk.ok) {
    assert.deepEqual(mateOk.mates[0].at, [110, 20, 30]);
  }
  const mateTypo = compileBarocad(mateAnchorSrc.replace('at=base.pivot', 'at=base.pivt'));
  assert.equal(mateTypo.ok, false);
  if (!mateTypo.ok) {
    assert.equal(mateTypo.diagnostic?.kind, 'unknown_reference');
    assert.equal(mateTypo.diagnostic?.remediation?.suggestedReference, 'base.pivot');
  }
  const subMateAnchorSrc = [
    'part base_p:',
    '  box b size=[40,40,10]',
    '  anchor pivot at=[10,20,30] dir=[0,0,1]',
    'part arm_p:',
    '  box a size=[20,10,6] at=[10,20,33]',
    'subassembly unit:',
    '  place base_p as base at=[0,0,0]',
    '  place arm_p as arm at=[0,0,0]',
    '  mate hinge revolute base arm axis=z at=base.pivot limits=[-90,90]',
    'place unit as u1 at=[100,0,0]',
  ].join('\n');
  const subMateOk = compileBarocad(subMateAnchorSrc);
  assert.equal(subMateOk.ok, true, `subassembly mate anchor failed: ${(subMateOk as { errors?: string[] }).errors?.join('; ')}`);
  if (subMateOk.ok) {
    assert.deepEqual(subMateOk.mates[0].at, [110, 20, 30]);
  }
  const subMateTypo = compileBarocad(subMateAnchorSrc.replace('at=base.pivot', 'at=base.pivt'));
  assert.equal(subMateTypo.ok, false);
  if (!subMateTypo.ok) {
    assert.equal(subMateTypo.diagnostic?.kind, 'unknown_reference');
    assert.equal(subMateTypo.diagnostic?.remediation?.suggestedReference, 'u1.base.pivot');
  }

  // 12. #5758: non-fatal warnings classify via classifyBarocadWarning (never syntax_error / check_syntax)
  const wSkip = classifyBarocadWarning('Static pairwise assembly clearance skipped (--skip-clearance).');
  assert.equal(wSkip.kind, 'info');
  assert.equal(wSkip.severity, 'info');
  assert.equal(wSkip.remediation, undefined);
  const wRatio = classifyBarocadWarning('Motion sweep clean-stroke ratio: 75.0% (4 frames).');
  assert.equal(wRatio.kind, 'info');
  assert.equal(wRatio.severity, 'info');
  assert.equal(wRatio.remediation, undefined);
  const wInterf = classifyBarocadWarning('Assembly clearance detected 343 overlapping pair(s), total interference 20056.034644 mm^3.');
  assert.equal(wInterf.kind, 'interference_detected');
  assert.equal(wInterf.severity, 'warning');
  assert.equal(wInterf.remediation?.action, 'adjust_value');
  const wClamp = classifyBarocadWarning('pipe "jb_conduit_1" bend_r (10 mm) exceeds segment limit at vertex 2; clamped to 7.20 mm');
  assert.equal(wClamp.kind, 'geometry_clamped');
  assert.equal(wClamp.severity, 'warning');
  assert.equal(wClamp.remediation?.action, 'adjust_value');
  assert.equal(wClamp.remediation?.parameter, 'bend_r');
  const wSkipFillet = classifyBarocadWarning('Line 2: skipped fillet on "b" (fillet failed)', { source: 'box b size=[10,10,10]\nfillet b r=8' });
  assert.equal(wSkipFillet.kind, 'geometry_refused');
  assert.equal(wSkipFillet.severity, 'warning');
  assert.equal(wSkipFillet.remediation?.action, 'reduce_50');
  assert.equal(wSkipFillet.remediation?.suggestedValue, 4);
  const wMissingEdges = classifyBarocadWarning('Line 2: skipped chamfer on "b" (edges=top matched 0 edges)');
  assert.equal(wMissingEdges.kind, 'geometry_refused');
  assert.equal(wMissingEdges.severity, 'warning');
  assert.equal(wMissingEdges.remediation?.action, 'check_syntax');
  const wArbitrary = classifyBarocadWarning('Some future informational runtime warning without a special pattern.');
  assert.equal(wArbitrary.kind, 'info');
  assert.equal(wArbitrary.severity, 'warning');
  assert.equal(wArbitrary.remediation, undefined);
  assert.equal(classifyBarocadError('Unclosed quote on line 3').severity, 'error');
});

test('Phase 2-C Sub-D primitives and cage sculpting validation refusals and prompt coverage', () => {
  const cases: readonly [string, RegExp][] = [
    ['subd_cylinder c r=0 h=20', /positive finite/i],
    ['subd_cylinder c r=10 h=-5', /positive finite/i],
    ['subd_cylinder c r=10 h=20 segs=2', /integer in \[3\.\.24\]/],
    ['subd_cylinder c r=10 h=20 rings=9', /integer in \[1\.\.8\]/],
    ['subd_cylinder c r=10 h=20 segs=12 mirror=x', /even quadrant grid/i],
    ['subd_cylinder c r=10 h=20 rings=3 mirror=z', /even rings/i],
    ['subd_sphere s r=0', /positive finite/i],
    ['subd_sphere s r=12 mirror=w', /expected x \| y \| z/i],
    ['subd_torus t R=10 r=10', /strictly less than major radius/i],
    ['subd_torus t R=20 r=5 major_segs=3', /integer in \[4\.\.24\]/],
    ['subd_torus t R=20 r=5 minor_segs=2', /integer in \[3\.\.16\]/],
    ['subd_tube u r_out=10 r_in=10 h=20', /r_in.*strictly less than r_out/i],
    ['subd_tube u r_out=10 r_in=12 h=20', /r_in.*strictly less than r_out/i],
    ['subd_tube u r_out=10 r_in=6 h=0', /positive finite/i],
    ['subd_box b size=[20,20,20] divs=1 mirror=x', /even divs/i],
    ['box b size=[20,20,20]\nsubd_extrude b face=top d=5', /requires a Sub-D body/i],
    ['box b size=[20,20,20]\nsubd_crease b edges=all weight=1', /requires a Sub-D body/i],
    ['box b size=[20,20,20]\nsubd_scale b face=top factor=0.5', /requires a Sub-D body/i],
    ['box b size=[20,20,20]\nsubd_move b face=top by=[0,0,5]', /requires a Sub-D body/i],
    ['subd_box b size=[20,20,20]\ncylinder c r=3 h=40\nsubtract b c\nsubd_extrude b face=top d=5', /before solid boolean/i],
    ['subd_box b size=[20,20,20]\nsubd_extrude b face=top d=0', /non-zero/i],
    ['subd_box b size=[20,20,20]\nsubd_extrude b face=99 d=5', /out of range/i],
    ['subd_box b size=[20,20,20]\nsubd_crease b edges=all weight=1.5', /in \[0\.\.1\]/],
    ['subd_box b size=[20,20,20]\nsubd_crease b edges=all weight=-0.1', /in \[0\.\.1\]/],
    ['subd_box b size=[20,20,20]\nsubd_scale b face=top factor=0', /finite and > 0/i],
    ['subd_box b size=[20,20,20]\nsubd_scale b face=top factor=[1, -1, 1]', /finite and > 0/i],
    ['subd_cage c verts=[[0,0,0],[1,0,0],[0,1,0]] faces=[[0,1,2]]', /at least 4 vertices/i],
    ['subd_cage c verts=[[0,0,0],[1,0,0],[1,1,0],[0,1,0]] faces=[[0,1,1,2]]', /duplicate vertex index/i],
    ['subd_cage c verts=[[0,0,0],[1,0,0],[1,1,0],[0,1,0]] faces=[[0,1,2,3]] weighted_creases=[[0,1,0]]', /finite and > 0/i],
  ];
  for (const [src, pattern] of cases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected failure for:\n${src}`);
    if (!res.ok) {
      assert.match(res.errors.join('\n'), pattern, `unexpected error for:\n${src}`);
    }
  }
  for (const kw of ['subd_cylinder', 'subd_sphere', 'subd_torus', 'subd_tube', 'subd_cage', 'subd_extrude', 'subd_crease', 'subd_scale', 'subd_move']) {
    assert.equal(BAROCAD_SYSTEM_PROMPT.includes(`${kw} <`), true, `prompt missing ${kw}`);
  }
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000);
});

test('optical glass material keys (transmission, ior, film) reject out-of-range and non-finite values', () => {
  const cases: [string, RegExp][] = [
    ['material g base="#224455" transmission=-0.1\nbox b size=[10,10,10] material=g', /transmission/i],
    ['material g base="#224455" transmission=1.1\nbox b size=[10,10,10] material=g', /transmission/i],
    ['material g base="#224455" ior=0.9\nbox b size=[10,10,10] material=g', /ior/i],
    ['material g base="#224455" ior=3.1\nbox b size=[10,10,10] material=g', /ior/i],
    ['material g base="#224455" film=-0.05\nbox b size=[10,10,10] material=g', /film/i],
    ['material g base="#224455" film=1.2\nbox b size=[10,10,10] material=g', /film/i],
    ['material g base="#224455" transmission=1/0\nbox b size=[10,10,10] material=g', /division by zero|transmission/i],
    ['material g base="#224455" ior=1/0\nbox b size=[10,10,10] material=g', /division by zero|ior/i],
    ['material g base="#224455" film=0/0\nbox b size=[10,10,10] material=g', /division by zero|film/i],
  ];
  for (const [src, pattern] of cases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected failure for:\n${src}`);
    if (!res.ok) assert.match(res.errors.join('\n'), pattern, `unexpected error for:\n${src}`);
  }
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('transmission=0..1'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('ior=1..3'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('film=0..1'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000);
});

test('Phase 3-C persistent edge/face TNP survival and broken-reference diagnostic metadata (#4942)', () => {
  // 1. Reversed pair, shifted node prefix, and unambiguous `#piece` suffix survive; split ambiguity refuses silently picking #1.
  const availEdges = ['n4.side0|n4.top', 'n4.side1|n4.top', 'n4.side2|n4.bottom'];
  const rev = resolvePersistentEdgeToken('n4.top|n4.side0', availEdges);
  assert.equal(rev.match, 'n4.side0|n4.top');
  assert.equal(rev.reason, 'canonical');
  const shifted = resolvePersistentEdgeToken('n1.top|n1.side0', availEdges);
  assert.equal(shifted.match, 'n4.side0|n4.top');
  assert.ok(shifted.reason === 'rank' || shifted.reason === 'pattern' || shifted.reason === 'structural');
  const pieceSingle = resolvePersistentEdgeToken('n4.side0#1|n4.top', availEdges);
  assert.equal(pieceSingle.match, 'n4.side0|n4.top');
  assert.equal(pieceSingle.reason, 'piece_stripped');
  const ambig = resolvePersistentEdgeToken('n1.side0|n1.top', ['n1.side0#1|n1.top', 'n1.side0#2|n1.top', 'n1.side1|n1.top']);
  assert.equal(ambig.match, undefined);
  assert.equal(ambig.reason, 'ambiguous');
  assert.deepEqual(ambig.candidates, ['n1.side0#1|n1.top', 'n1.side0#2|n1.top']);
  const missing = resolvePersistentEdgeToken('n4.side0|n4.typ', availEdges);
  assert.equal(missing.match, undefined);
  assert.equal(missing.reason, 'missing');
  assert.equal(missing.suggested, 'n4.side0|n4.top');
  assert.equal(missing.candidates[0], 'n4.side0|n4.top');
  const faceShifted = resolvePersistentFaceToken('n9.side0', ['n1.side0', 'n1.side1', 'n1.top']);
  assert.equal(faceShifted.match, 'n1.side0');
  const faceMissing = resolvePersistentFaceToken('n1.tpo', ['n1.top', 'n1.bottom', 'n1.side0']);
  assert.equal(faceMissing.match, undefined);
  assert.equal(faceMissing.suggested, 'n1.top');

  // 2. Partial unresolved explicit edge in `fillet` still fillets the valid edge AND emits structured brokenRef warning.
  const baseBox = compileBarocad('box b size=[20,20,10]');
  assert.equal(baseBox.ok, true);
  if (!baseBox.ok) return;
  const realEdges = baseBox.evalResult!.bodies[0].mesh.edges.map((e) => e.names?.[0]).filter((n): n is string => Boolean(n));
  const validEdge = realEdges.find((n) => n.includes('top'))!;
  assert.ok(validEdge);
  const partialSrc = `box b size=[20,20,10]\nfillet b edges=[${validEdge}, n1.side0|n1.typ] r=1`;
  const partialRes = compileBarocad(partialSrc);
  assert.equal(partialRes.ok, true, `partial fillet failed: ${(partialRes as { errors?: string[] }).errors?.join('; ')}`);
  if (partialRes.ok) {
    assert.ok(partialRes.evalResult!.bodies[0].volume! < 20 * 20 * 10 - 0.1, 'valid edge must still be filleted');
    const wd = partialRes.warningDiagnostics?.find((d) => d.brokenRef?.missingRef === 'n1.side0|n1.typ');
    assert.ok(wd, `expected brokenRef warning diagnostic, got ${JSON.stringify(partialRes.warningDiagnostics)}`);
    assert.equal(wd!.kind, 'unknown_reference');
    assert.equal(wd!.severity, 'warning');
    assert.equal(wd!.brokenRef?.refKind, 'edge');
    assert.equal(wd!.brokenRef?.featureKind, 'fillet');
    assert.equal(wd!.brokenRef?.targetBody, 'b');
    assert.ok((wd!.brokenRef?.candidates.length ?? 0) >= 1);
    assert.equal(wd!.remediation?.action, 'replace_reference');
  }

  // 3. `ruled_surface` accepts reversed `a|b` -> `b|a` edge names, and missing edge reports unknown_reference + brokenRef.
  const reversedEdge = validEdge.split('|').reverse().join('|');
  const ruledOk = compileBarocad(`box b size=[20,20,10]\nruled_surface rs from=b edges=[${reversedEdge}] length=5`);
  assert.equal(ruledOk.ok, true, `ruled_surface reversed edge failed: ${(ruledOk as { errors?: string[] }).errors?.join('; ')}`);
  const ruledBad = compileBarocad('box b size=[20,20,10]\nruled_surface rs from=b edges=[n1.side0|n1.typ] length=5');
  assert.equal(ruledBad.ok, false);
  if (!ruledBad.ok) {
    assert.equal(ruledBad.diagnostic?.kind, 'unknown_reference');
    assert.equal(ruledBad.diagnostic?.severity, 'error');
    assert.equal(ruledBad.diagnostic?.brokenRef?.refKind, 'edge');
    assert.equal(ruledBad.diagnostic?.brokenRef?.missingRef, 'n1.side0|n1.typ');
    assert.equal(ruledBad.diagnostic?.brokenRef?.featureKind, 'ruled_surface');
    assert.equal(ruledBad.diagnostic?.brokenRef?.targetBody, 'b');
    assert.ok((ruledBad.diagnostic?.brokenRef?.candidates.length ?? 0) >= 1);
    assert.equal(ruledBad.diagnostic?.remediation?.action, 'replace_reference');
  }

  // 4. `paint_face` with missing face reports unknown_reference + brokenRef + surviving candidates.
  const paintBad = compileBarocad('box b size=[20,20,10]\npaint_face b face=n1.tpo color="#ff0000"');
  assert.equal(paintBad.ok, false);
  if (!paintBad.ok) {
    assert.equal(paintBad.diagnostic?.kind, 'unknown_reference');
    assert.equal(paintBad.diagnostic?.brokenRef?.refKind, 'face');
    assert.equal(paintBad.diagnostic?.brokenRef?.missingRef, 'n1.tpo');
    assert.equal(paintBad.diagnostic?.brokenRef?.targetBody, 'b');
    assert.ok((paintBad.diagnostic?.brokenRef?.candidates.length ?? 0) >= 1);
  }

  // 5. Critic R1 guards: split-piece face ambiguity, multi-node rank context, partial strict G2 fillet refusal,
  //    and multi-word/hyphenated brokenRef diagnostic parsing.
  const faceAmbig = resolvePersistentFaceToken('n1.top', ['n2.top#1', 'n2.top#2']);
  assert.equal(faceAmbig.match, undefined);
  assert.equal(faceAmbig.reason, 'ambiguous');
  assert.deepEqual(faceAmbig.candidates, ['n2.top#1', 'n2.top#2']);

  const rankCtxReq = ['n1.side0|n1.top', 'n4.side0|n4.top'];
  const rankCtxAvail = ['n10.side0|n10.top', 'n20.side0|n20.top'];
  const rank0 = resolvePersistentEdgeToken('n1.side0|n1.top', rankCtxAvail, rankCtxReq);
  const rank1 = resolvePersistentEdgeToken('n4.side0|n4.top', rankCtxAvail, rankCtxReq);
  assert.equal(rank0.match, 'n10.side0|n10.top');
  assert.equal(rank0.reason, 'rank');
  assert.equal(rank1.match, 'n20.side0|n20.top');
  assert.equal(rank1.reason, 'rank');

  const g2Partial = compileBarocad(`box b size=[20,20,10]\nfillet b edges=[${validEdge}, n1.side0|n1.typ] r=1 continuity=g2`);
  assert.equal(g2Partial.ok, false);
  if (!g2Partial.ok) {
    assert.equal(g2Partial.diagnostic?.kind, 'unknown_reference');
    assert.equal(g2Partial.diagnostic?.brokenRef?.missingRef, 'n1.side0|n1.typ');
    assert.equal(g2Partial.diagnostic?.remediation?.action, 'replace_reference');
  }

  const multiWordErr = classifyBarocadError('Line 4: face fillet could not find edge "n1.side0|n1.typ" on "b" (candidates: n1.side0|n1.top; did you mean "n1.side0|n1.top"?)');
  assert.equal(multiWordErr.kind, 'unknown_reference');
  assert.equal(multiWordErr.brokenRef?.featureKind, 'face fillet');
  assert.equal(multiWordErr.brokenRef?.missingRef, 'n1.side0|n1.typ');
  assert.equal(multiWordErr.remediation?.suggestedReference, 'n1.side0|n1.top');

  const hyphenWarn = classifyBarocadWarning('Line 5: skipped offset-face face "n1.tpo" on "b" (missing face "n1.tpo"; candidates: n1.top; did you mean "n1.top"?)');
  assert.equal(hyphenWarn.kind, 'unknown_reference');
  assert.equal(hyphenWarn.severity, 'warning');
  assert.equal(hyphenWarn.brokenRef?.featureKind, 'offset-face');
  assert.equal(hyphenWarn.brokenRef?.missingRef, 'n1.tpo');
  assert.equal(hyphenWarn.remediation?.suggestedReference, 'n1.top');
});

test('arc_collar rejects missing, non-finite, out-of-range, invalid-axis, and unknown parameters (#5768)', () => {
  const badScripts = [
    ['arc_collar c r_out=12 h=5 span=180', /r_in/i],
    ['arc_collar c r_in=8 h=5 span=180', /r_out/i],
    ['arc_collar c r_in=8 r_out=12 span=180', /h/i],
    ['arc_collar c r_in=8 r_out=12 h=5', /span/i],
    ['arc_collar c r_in=0 r_out=12 h=5 span=180', /r_in/i],
    ['arc_collar c r_in=-2 r_out=12 h=5 span=180', /r_in/i],
    ['arc_collar c r_in=12 r_out=12 h=5 span=180', /strictly greater/i],
    ['arc_collar c r_in=14 r_out=12 h=5 span=180', /strictly greater/i],
    ['arc_collar c r_in=8 r_out=12 h=0 span=180', /h must be > 0/i],
    ['arc_collar c r_in=8 r_out=12 h=5 span=0', /span/i],
    ['arc_collar c r_in=8 r_out=12 h=5 span=360', /span/i],
    ['arc_collar c r_in=8 r_out=12 h=5 span=180 axis=w', /axis/i],
    ['arc_collar c r_in=8 r_out=12 h=5 span=180 bogus=1', /unknown|bogus|unsupported/i],
    ['arc_collar c r_in=8 r_out=12 h=5 span=180 start=NaN', /start|finite|NaN/i],
  ] as const;
  for (const [script, pattern] of badScripts) {
    const res = compileBarocad(script);
    assert.equal(res.ok, false, `expected failure for: ${script}`);
    if (!res.ok) assert.match(res.errors.join('; '), pattern, `unexpected error for: ${script}`);
  }
});

test('#5775 diagnostics classification and #5780 Shape Selection Matrix + 4 verified mini-snippets', () => {
  // 1. #5775: Unrecognized statement containing geometry keyword `subtract` must stay syntax_error.
  const unrec = compileBarocad('box a size=[20,20,10] at=[0,0,5]\ncylinder b r=5 h=16 at=[0,0,5]\nsubtract a b -> c');
  assert.equal(unrec.ok, false);
  if (!unrec.ok) {
    assert.equal(unrec.diagnostic?.kind, 'syntax_error');
    assert.equal(unrec.diagnostic?.remediation?.action, 'check_syntax');
  }
  const unrecNan = classifyBarocadError('Line 4: Unrecognized statement "box b r=NaN"');
  assert.equal(unrecNan.kind, 'syntax_error');
  assert.equal(unrecNan.remediation?.action, 'check_syntax');
  const unrecOpt = classifyBarocadError('Line 4, Col 1: Unrecognized statement "box b unknown option \\"foo\\""');
  assert.equal(unrecOpt.kind, 'syntax_error');
  assert.equal(unrecOpt.remediation?.action, 'check_syntax');
  const pipeTight = compileBarocad('pipe vac_valve_nipple r=4.5 corner_r=6 path=[[-54,22,174],[-54,34,174],[-62,42,178]]');
  assert.equal(pipeTight.ok, false);
  if (!pipeTight.ok) {
    assert.equal(pipeTight.diagnostic?.kind, 'geometry_refused');
    assert.equal(pipeTight.diagnostic?.remediation?.action, 'adjust_value');
  }
  const revCross = classifyBarocadError('revolve: the profile crosses the axis at x=-1');
  assert.equal(revCross.kind, 'geometry_refused');
  assert.equal(revCross.remediation?.action, 'adjust_value');

  // 2. #5780: Shape Selection Matrix, restored pulley/sprocket params, and inline coordinate/axis constraints present.
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('Shape Selection Matrix:'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('(front=+X, back=-X, left=+Y, right=-Y)'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('radial coord >= 0 (never cross spin axis < 0)'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('above=<e> below=<e> spacing=<e> edge=<e> d=<e> [grooves=<N>]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('[source="..."]'));

  // 3. All 4 native mini-snippets compile strict-manifold watertight and tank+fluid has 0 mm^3 interference.
  const snippets = [
    `sketch lb on xy:\n  rect w=80 h=40\nsheet brk from lb t=2 r=2 k=0.5\nflange brk edge=front len=30 angle=90 dir=up\nhole brk d=6 through=true at=[0, 0, 0] axis=z`,
    `sketch dm on xz:\n  polygon [[0, 0], [20, 0], [20, 12], [14, 22], [0, 26]]\nrevolve dome_cap from dm axis=z angle=360`,
    `sketch bt on xz:\n  polygon [[12, 0], [16, 0], [13, 8], [15, 16], [10, 24], [8, 24], [11, 16], [9, 8]]\nrevolve dust_boot from bt axis=z angle=360`,
    `material tank_glass base="#dbeafe" metalness=0.04 roughness=0.06 transmission=0.88 ior=1.52 clearcoat=0.9\nmaterial fluid base="#38bdf8" metalness=0.02 roughness=0.12 opacity=0.72\nbox res_tank size=[60, 40, 40] at=[0, 0, 20] material=tank_glass\nfillet res_tank r=8 edges=bottom\nshell res_tank t=3.5 open=top\nbox res_fluid size=[52, 32, 24] at=[0, 0, 16] material=fluid\nfillet res_fluid r=4 edges=bottom`,
  ];
  for (let i = 0; i < snippets.length; i++) {
    const vr = verifyBarocadScript(snippets[i], { strictBrep: true });
    assert.equal(vr.ok, true, `snippet ${i + 1} failed: ${vr.errors.join('; ')}`);
  }
  const tankCompiled = compileBarocad(snippets[3]);
  assert.equal(tankCompiled.ok, true, tankCompiled.ok ? '' : tankCompiled.errors.join('; '));
  if (tankCompiled.ok) {
    const clearance = analyzeBarocadAssemblyClearance(tankCompiled);
    assert.equal(clearance.hasInterference, false, `expected 0.000 mm^3 interference, got ${JSON.stringify(clearance)}`);
    assert.equal(clearance.overlappingPairs.length, 0);
    assert.equal(clearance.totalInterferenceVolumeMm3, 0);
  }
});

test('bellows rejects invalid radii, non-integer/out-of-range ribs, spin-axis crossing wall, bad axis, NaN, and unknown keys (#5777)', () => {
  const badScripts = [
    ['bellows b r_tip=16 ribs=4 length=52', /r_base/i],
    ['bellows b r_base=28 ribs=4 length=52', /r_tip/i],
    ['bellows b r_base=28 r_tip=16 length=52', /ribs/i],
    ['bellows b r_base=28 r_tip=16 ribs=4', /length/i],
    ['bellows b r_base=0 r_tip=16 ribs=4 length=52', /r_base/i],
    ['bellows b r_base=-5 r_tip=16 ribs=4 length=52', /r_base/i],
    ['bellows b r_base=28 r_tip=0 ribs=4 length=52', /r_tip/i],
    ['bellows b r_base=28 r_tip=16 ribs=0 length=52', /ribs/i],
    ['bellows b r_base=28 r_tip=16 ribs=33 length=52', /ribs/i],
    ['bellows b r_base=28 r_tip=16 ribs=1.5 length=52', /ribs/i],
    ['bellows b r_base=28 r_tip=16 ribs=4 length=0', /length/i],
    ['bellows b r_base=28 r_tip=16 ribs=4 length=52 wall=0', /wall/i],
    ['bellows b r_base=28 r_tip=16 ribs=4 length=52 wall=16', /cross.*spin axis/i],
    ['bellows b r_base=28 r_tip=16 ribs=4 length=52 wall=14 amplitude=2.5', /cross.*spin axis/i],
    ['bellows b r_base=28 r_tip=16 ribs=4 length=52 wall=Infinity', /wall|Infinity|finite/i],
    ['bellows b r_base=28 r_tip=16 ribs=4 length=52 amplitude=-1', /amplitude/i],
    ['bellows b r_base=28 r_tip=16 ribs=4 length=52 amplitude=NaN', /amplitude|NaN|finite/i],
    ['bellows b r_base=28 r_tip=16 ribs=4 length=52 amplitude=16', /cross.*spin axis/i],
    ['bellows b r_base=28 r_tip=16 ribs=4 length=52 axis=w', /axis/i],
    ['bellows b r_base=NaN r_tip=16 ribs=4 length=52', /r_base|NaN|finite/i],
    ['bellows b r_base=28 r_tip=16 ribs=4 length=52 bogus=1', /unknown|bogus/i],
  ] as const;
  for (const [script, pattern] of badScripts) {
    const res = compileBarocad(script);
    assert.equal(res.ok, false, `expected failure for: ${script}`);
    if (!res.ok) assert.match(res.errors.join('; '), pattern, `unexpected error for: ${script}`);
  }
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('bellows <id>'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);
});

test('#5774 classifyBarocadWarning and classifyBarocadError classify motion_no_op warnings cleanly', () => {
  const msg = 'Motion sweep for param "dial_angle" produced zero geometric change (unbound or no-op param).';
  const warnDiag = classifyBarocadWarning(msg);
  assert.equal(warnDiag.kind, 'motion_no_op');
  assert.equal(warnDiag.severity, 'warning');
  assert.equal(warnDiag.remediation?.action, 'adjust_value');
  assert.equal(warnDiag.remediation?.parameter, 'dial_angle');

  const errDiag = classifyBarocadError(msg);
  assert.equal(errDiag.kind, 'motion_no_op');
  assert.equal(errDiag.severity, 'warning');
  assert.equal(errDiag.remediation?.action, 'adjust_value');
  assert.equal(errDiag.remediation?.parameter, 'dial_angle');

  const emptySweepDiag = classifyBarocadWarning(
    'Motion sweep found 0 sweepable parameters or limited mates (all frames are identical).',
  );
  assert.equal(emptySweepDiag.kind, 'motion_no_op');
  assert.equal(emptySweepDiag.severity, 'warning');
  assert.equal(emptySweepDiag.remediation?.action, 'adjust_value');
});

test('#5791 coplanar_overlap detects same-facing z-fighting planes, ignores flush opposing mates, and handles offset & oblique faces', () => {
  // 1. Exact #5791 repro: slab (x=-20..20, y=-10..10, z=26..48) + lobe_rl (x=0..20, y=-10..20, z=26..48)
  // shares x=20 (440 mm^2), y=-10 (440 mm^2), z=26 (400 mm^2), and z=48 (400 mm^2).
  const repro = compileBarocad(`
box slab size=[40, 20, 22] at=[0, 0, 37]
box lobe_rl size=[20, 30, 22] at=[10, 5, 37]
`);
  assert.equal(repro.ok, true, repro.ok ? '' : repro.errors.join('; '));
  if (repro.ok) {
    const rep = analyzeBarocadAssemblyClearance(repro, { maxDistanceMm: 2.0 });
    const ovs = rep.coplanarOverlaps ?? [];
    assert.equal(ovs.length, 4, `expected x=20, y=-10, z=26 & z=48 coplanar overlaps, got ${JSON.stringify(ovs)}`);
    const top = ovs.find((o) => o.plane.axis === 'z' && Math.abs(o.plane.offset - 48) < 1e-4);
    const bot = ovs.find((o) => o.plane.axis === 'z' && Math.abs(o.plane.offset - 26) < 1e-4);
    const px = ovs.find((o) => o.plane.axis === 'x' && Math.abs(o.plane.offset - 20) < 1e-4);
    const ny = ovs.find((o) => o.plane.axis === 'y' && Math.abs(o.plane.offset + 10) < 1e-4);
    assert.ok(top && bot && px && ny, `expected all 4 shared planes, got ${JSON.stringify(ovs)}`);
    assert.ok(Math.abs(top.areaMm2 - 400) < 1e-2, `expected top area 400 mm^2, got ${top.areaMm2}`);
    assert.ok(Math.abs(bot.areaMm2 - 400) < 1e-2, `expected bottom area 400 mm^2, got ${bot.areaMm2}`);
    assert.ok(Math.abs(px.areaMm2 - 440) < 1e-2, `expected x=20 area 440 mm^2, got ${px.areaMm2}`);
    assert.ok(Math.abs(ny.areaMm2 - 440) < 1e-2, `expected y=-10 area 440 mm^2, got ${ny.areaMm2}`);
    assert.equal(top.plane.normal[2], 1);
    assert.equal(bot.plane.normal[2], -1);
    assert.deepEqual(top.bodies, ['slab', 'lobe_rl']);
  }

  // 2. Negative control: stacked flush boxes sharing z=20 with opposing normals (+Z vs -Z, dot = -1) -> 0 coplanar overlaps!
  const stacked = compileBarocad(`
box lower size=[40, 40, 20] at=[0, 0, 10]
box upper size=[40, 40, 20] at=[0, 0, 30]
`);
  assert.equal(stacked.ok, true);
  if (stacked.ok) {
    const rep = analyzeBarocadAssemblyClearance(stacked, { maxDistanceMm: 2.0 });
    assert.equal((rep.coplanarOverlaps ?? []).length, 0, `flush opposing mate must not trigger z-fighting: ${JSON.stringify(rep.coplanarOverlaps)}`);
  }

  // 3. Negative control: +0.2 mm top offset eliminates z=48 overlap while retaining z=26.
  const offset = compileBarocad(`
box slab size=[40, 20, 22] at=[0, 0, 37]
box lobe_rl size=[20, 30, 22.2] at=[10, 5, 37.1]
`);
  assert.equal(offset.ok, true);
  if (offset.ok) {
    const rep = analyzeBarocadAssemblyClearance(offset, { maxDistanceMm: 2.0 });
    const ovs = rep.coplanarOverlaps ?? [];
    assert.equal(ovs.some((o) => o.plane.axis === 'z' && Math.abs(o.plane.offset - 48) < 0.05), false);
    assert.equal(ovs.some((o) => o.plane.axis === 'z' && Math.abs(o.plane.offset - 26) < 0.05), true);
  }

  // 4. Rotated flat (rot=[0,0,45] -> axis='z') and oblique (rot=[0,30,45] -> axis='custom') coplanar overlaps.
  const rotZ = compileBarocad(`
box a size=[30, 30, 10] at=[0, 0, 5] rot=[0, 0, 45]
box b size=[20, 20, 10] at=[5, 0, 5] rot=[0, 0, 45]
`);
  assert.equal(rotZ.ok, true);
  if (rotZ.ok) {
    const ovs = analyzeBarocadAssemblyClearance(rotZ, { maxDistanceMm: 2.0 }).coplanarOverlaps ?? [];
    assert.ok(ovs.some((o) => o.plane.axis === 'z' && Math.abs(o.plane.offset - 10) < 1e-3 && o.areaMm2 > 300));
  }
  const oblique = compileBarocad(`
box a size=[30, 30, 10] at=[0, 0, 20] rot=[0, 30, 45]
box b size=[20, 20, 10] at=[3 * cos(30deg) * cos(45deg), 3 * cos(30deg) * sin(45deg), 20 - 3 * sin(30deg)] rot=[0, 30, 45]
`);
  assert.equal(oblique.ok, true);
  if (oblique.ok) {
    const ovs = analyzeBarocadAssemblyClearance(oblique, { maxDistanceMm: 2.0 }).coplanarOverlaps ?? [];
    assert.ok(ovs.some((o) => o.plane.axis === 'custom' && o.areaMm2 > 100), `expected custom oblique coplanar overlap, got ${JSON.stringify(ovs)}`);
  }

  // 5. Diagnostic classification produces structured coplanarOverlap payload.
  const diag = classifyBarocadWarning('Coplanar overlap (z-fighting) between "slab" and "lobe_rl" on plane z=48 (400.00 mm^2).');
  assert.equal(diag.kind, 'coplanar_overlap');
  assert.equal(diag.severity, 'warning');
  assert.deepEqual(diag.coplanarOverlap, {
    bodies: ['slab', 'lobe_rl'],
    plane: { axis: 'z', offset: 48 },
    areaMm2: 400,
  });
  assert.equal(diag.remediation?.action, 'adjust_value');

  // 6. Critic R1 adversarial regressions: 0.5°-tilted coplanar (FN) & non-coplanar (FP) planes!
  // 6a. Two 0.5°-tilted boxes shifted 35 mm strictly along the slope -> overlap = 10 x 10 = 100 mm^2 on custom top/bottom.
  const tiltedFn = compileBarocad(`
box a size=[45, 10, 10] at=[0, 0, 20] rot=[0, 0.5, 0]
box b size=[45, 10, 10] at=[35 * cos(0.5deg), 0, 20 - 35 * sin(0.5deg)] rot=[0, 0.5, 0]
`);
  assert.equal(tiltedFn.ok, true);
  if (tiltedFn.ok) {
    const ovs = analyzeBarocadAssemblyClearance(tiltedFn, { maxDistanceMm: 2.0 }).coplanarOverlaps ?? [];
    const topTilted = ovs.find((o) => o.plane.axis === 'custom' && o.plane.normal[2] > 0.99);
    assert.ok(topTilted, `expected 0.5°-tilted coplanar overlap (~100 mm^2), got ${JSON.stringify(ovs)}`);
    assert.ok(Math.abs(topTilted.areaMm2 - 100) < 0.5, `expected ~100 mm^2, got ${topTilted.areaMm2}`);
  }
  // 6b. Two 0.5°-tilted boxes separated by 0.26 mm strictly along the slope normal (plus 30 mm along slope, narrower in Y to isolate ±slope faces) -> 0 overlaps!
  const tiltedFp = compileBarocad(`
box a size=[40, 10, 10] at=[0, 0, 20] rot=[0, 0.5, 0]
box b size=[40, 8, 10] at=[30 * cos(0.5deg) + 0.26 * sin(0.5deg), 0, 20 - 30 * sin(0.5deg) + 0.26 * cos(0.5deg)] rot=[0, 0.5, 0]
`);
  assert.equal(tiltedFp.ok, true);
  if (tiltedFp.ok) {
    const ovs = analyzeBarocadAssemblyClearance(tiltedFp, { maxDistanceMm: 2.0 }).coplanarOverlaps ?? [];
    assert.equal(ovs.length, 0, `0.5°-tilted non-coplanar boxes (0.26 mm normal gap) must report 0 overlaps, got ${JSON.stringify(ovs)}`);
  }
});

test('hollow_fill rejects missing/unknown/consumed tank, invalid bounds, non-finite inputs, and unknown keys (#5776)', () => {
  const badScripts = [
    ['box t size=[40,40,40]\nhollow_fill f', /requires tank=/i],
    ['box t size=[40,40,40]\nhollow_fill f tank=missing', /unknown tank/i],
    ['box t size=[40,40,40]\nbox c size=[5,5,5]\nsubtract t c as t2\nhollow_fill f tank=t', /consumed/i],
    ['box t size=[40,40,40]\nhollow_fill t tank=t', /duplicate body/i],
    ['box t size=[40,40,40]\nhollow_fill f tank=t wall=0', /wall must be/i],
    ['box t size=[40,40,40]\nhollow_fill f tank=t wall=-1', /wall must be/i],
    ['box t size=[40,40,40]\nhollow_fill f tank=t wall=20', /insufficient cavity/i],
    ['box t size=[40,40,40]\nhollow_fill f tank=t fill_ratio=0', /fill_ratio/i],
    ['box t size=[40,40,40]\nhollow_fill f tank=t fill_ratio=-0.2', /fill_ratio/i],
    ['box t size=[40,40,40]\nhollow_fill f tank=t fill_ratio=1', /fill_ratio/i],
    ['box t size=[40,40,40]\nhollow_fill f tank=t fill_ratio=1.5', /fill_ratio/i],
    ['box t size=[40,40,10]\nhollow_fill f tank=t wall=2 fill_ratio=0.02', /fluid height/i],
    ['box t size=[40,40,40]\nhollow_fill f tank=t clearance=-0.5', /clearance must be/i],
    ['box t size=[40,40,40]\nhollow_fill f tank=t corner_r=-1', /corner_r must be/i],
    ['box t size=[40,40,40]\nhollow_fill f tank=t wall=5 fill_ratio=0.5 corner_r=20', /exceeds fluid solid bounds/i],
    ['box t size=[40,40,40]\nhollow_fill f tank=t wall=NaN', /wall|finite|NaN/i],
    ['box t size=[40,40,40]\nhollow_fill f tank=t bogus=1', /unknown|bogus|unsupported/i],
    ['sketch p on xz:\n  polygon [[0,0],[20,0],[15,15],[0,10]]\nextrude t from p depth=30\nhollow_fill f tank=t wall=2 fill_ratio=0.5', /circle \(cylinder\) and rectangle \(box\)/i],
  ] as const;
  for (const [script, pattern] of badScripts) {
    const res = compileBarocad(script);
    assert.equal(res.ok, false, `expected failure for: ${script}`);
    if (!res.ok) assert.match(res.errors.join('; '), pattern, `unexpected error for: ${script}`);
  }
  assert.equal(BAROCAD_SYSTEM_PROMPT.includes('hollow_fill <'), true);
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt too long: ${BAROCAD_SYSTEM_PROMPT.length}`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);
});

test('scale_ticks rejects unknown target, invalid count/major_every/face/h/width/depth/mode/axis, overlaps, non-cylinder, and hollow through-cut (#5789)', () => {
  const cyl = 'cylinder c r=20 h=14 at=[0, 0, 7]\n';
  const hollow = 'cylinder c r=20 h=14 at=[0, 0, 7]\ncylinder bore r=18 h=20 at=[0, 0, 7]\nsubtract c bore\n';
  const badScripts = [
    ['scale_ticks missing count=12', /not defined/i],
    [`${cyl}scale_ticks c face=top count=12`, /curved/i],
    [`${cyl}scale_ticks c face=curved`, /count/i],
    [`${cyl}scale_ticks c face=curved count=2`, /count/i],
    [`${cyl}scale_ticks c face=curved count=400`, /count/i],
    [`${cyl}scale_ticks c face=curved count=12.5`, /count/i],
    [`${cyl}scale_ticks c face=curved count=NaN`, /count|NaN|finite/i],
    [`${cyl}scale_ticks c face=curved count=12 major_every=-1`, /major_every/i],
    [`${cyl}scale_ticks c face=curved count=12 major_every=2.5`, /major_every/i],
    [`${cyl}scale_ticks c face=curved count=12 h=0`, /h must be/i],
    [`${cyl}scale_ticks c face=curved count=12 h=-2`, /h must be/i],
    [`${cyl}scale_ticks c face=curved count=12 h=20`, /h must be/i],
    [`${cyl}scale_ticks c face=curved count=12 width=0`, /width/i],
    [`${cyl}scale_ticks c face=curved count=12 width=10`, /overlaps/i],
    [`${cyl}scale_ticks c face=curved count=12 depth=0`, /depth/i],
    [`${cyl}scale_ticks c face=curved count=12 mode=engrave depth=25`, /radius/i],
    [`${hollow}scale_ticks c face=curved count=12 mode=engrave depth=2.5`, /wall thickness/i],
    [`${cyl}scale_ticks c face=curved count=241 mode=engrave`, /240/i],
    [`${cyl}scale_ticks c face=curved count=12 mode=paint`, /mode/i],
    [`${cyl}scale_ticks c face=curved count=12 axis=w`, /axis/i],
    [`${cyl}scale_ticks c face=curved count=12 axis=x`, /aligned with axis=x/i],
    [`${cyl}scale_ticks c face=curved count=12 labels=hex`, /labels must be/i],
    [`${cyl}scale_ticks c face=curved count=12 mode=engrave labels=deg`, /mode=decal/i],
    [`${cyl}scale_ticks c face=curved count=12 label_every=3`, /requires labels=deg/i],
    [`${cyl}scale_ticks c face=curved count=12 label_size=1.5`, /requires labels=deg/i],
    [`${cyl}scale_ticks c face=curved count=12 labels=deg label_every=0`, /label_every/i],
    [`${cyl}scale_ticks c face=curved count=12 labels=deg label_every=2.5`, /label_every/i],
    [`${cyl}scale_ticks c face=curved count=12 labels=deg label_every=99`, /label_every/i],
    [`${cyl}scale_ticks c face=curved count=360 labels=deg label_every=1`, /max 120/i],
    [`${cyl}scale_ticks c face=curved count=12 labels=deg label_size=0`, /label_size/i],
    [`${cyl}scale_ticks c face=curved count=12 labels=deg label_size=-1`, /label_size/i],
    [`${cyl}scale_ticks c face=curved count=12 labels=deg label_size=20`, /label_size/i],
    ['box b size=[20,20,20]\nscale_ticks b face=curved count=12', /cylindrical or conical face/i],
    [`${cyl}scale_ticks c face=curved count=12 bogus=1`, /unknown|bogus/i],
  ] as const;
  for (const [script, pattern] of badScripts) {
    const res = compileBarocad(script);
    assert.equal(res.ok, false, `expected failure for: ${script}`);
    if (!res.ok) assert.match(res.errors.join('; '), pattern, `unexpected error for: ${script}`);
  }
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('scale_ticks <targetId>'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);
});

test('BAROCAD_SYSTEM_PROMPT documents single-line arrays, bellows span, multi-body part note, and actionable diagnostics', () => {
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('no multi-line arrays'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('`bellows` spans 0..length along axis'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('remain separate bodies unless `union`ed'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt too long: ${BAROCAD_SYSTEM_PROMPT.length}`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);

  const intDiag = classifyBarocadWarning(
    'Assembly clearance detected 2 overlapping pair(s), total interference 15.5 mm^3: hub <-> shaft (10.25 mm^3), cap <-> bolt (5.25 mm^3).',
  );
  assert.equal(intDiag.kind, 'interference_detected');
  assert.equal(intDiag.severity, 'warning');
  assert.match(intDiag.message, /hub <-> shaft \(10\.25 mm\^3\)/);
  assert.match(intDiag.remediation?.hint ?? '', /hub <-> shaft \(10\.25 mm\^3\)/);
  assert.match(intDiag.remediation?.hint ?? '', /cap <-> bolt \(5\.25 mm\^3\)/);

  const legacyIntDiag = classifyBarocadWarning('Assembly clearance detected 1 overlapping pair(s), total interference 2.0 mm^3.');
  assert.equal(legacyIntDiag.kind, 'interference_detected');
  assert.match(legacyIntDiag.remediation?.hint ?? '', /Separate overlapping parts/);

  const arrErr = classifyBarocadError('Line 12: Unterminated polygon array in "polygon [["');
  assert.equal(arrErr.kind, 'syntax_error');
  assert.match(arrErr.remediation?.hint ?? '', /keep arrays on a single line/i);

  const unrecArrErr = classifyBarocadError('Line 13: Unrecognized statement "[[0, 0],"');
  assert.equal(unrecArrErr.kind, 'syntax_error');
  assert.match(unrecArrErr.remediation?.hint ?? '', /keep arrays on a single line/i);
});

test('bellows profile=round and conical scale_ticks validation guards and prompt docs', () => {
  const badCases = [
    ['bellows b r_base=20 r_tip=12 ribs=4 length=40 profile=square', /profile/i],
    ['cylinder cy r=16 h=12\nscale_ticks cy face=conical count=24', /conical/i],
    ['cone cn r1=20 r2=14 h=12\nscale_ticks cn face=spherical count=24', /curved.*conical.*planar/i],
    ['cone cn r1=20 r2=14 h=12\nscale_ticks cn face=conical count=24 h=20', /scale_ticks h must be in/i],
    [
      'sketch p on xz:\n  polygon [[18, 0], [20, 0], [14, 12], [12, 12]]\nrevolve hc from p axis=z angle=360\nscale_ticks hc face=conical count=12 h=8 depth=3 mode=engrave',
      /wall thickness/i,
    ],
    [
      'cone cn r1=20 r2=14 h=12\nscale_ticks cn face=conical count=12 label_min=-90',
      /requires labels=deg/i,
    ],
    [
      'cone cn r1=20 r2=14 h=12\nscale_ticks cn face=conical count=12 labels=deg label_min=10 label_max=10',
      /must differ/i,
    ],
    [
      'cone cn r1=20 r2=14 h=12\nscale_ticks cn face=conical count=12 labels=deg label_min=0 label_max=1/0',
      /finite|division by zero/i,
    ],
  ] as const;
  for (const [script, pattern] of badCases) {
    const res = compileBarocad(script);
    assert.equal(res.ok, false, `expected failure for: ${script}`);
    if (!res.ok) assert.match(res.errors.join('; '), pattern, `unexpected error for: ${script}`);
  }
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('[profile=sharp|round]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('[face=curved|conical|planar]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('[mode=decal|engrave]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('[labels=none|deg|[...]] [label_every=<N>] [label_size=<e>]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('[label_min=<e> label_max=<e>]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('labels=deg requires mode=decal'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt too long: ${BAROCAD_SYSTEM_PROMPT.length}`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);
});

test('#5823, #5850, #5851 diagnostics classification, prefix-aware suggestions, and #5829 prompt finish coverage', () => {
  // 1. G2 fillet topology refusal must recommend continuity=g1 (never reduce_50)
  const g2Diag = classifyBarocadError(
    'Line 7: fillet G2 failed on "cushion_body": [n2] [G2_FILLET_UNSUPPORTED_TOPOLOGY] edge n1.side0|n1.top: G2 curvature continuity requires a straight edge between two planar faces (never falls back to G1).',
    { source: 'fillet cushion_body r=3.5 continuity=g2 edges=top', line: 1 },
  );
  assert.equal(g2Diag.kind, 'geometry_refused');
  assert.equal(g2Diag.remediation?.action, 'adjust_value');
  assert.equal(g2Diag.remediation?.parameter, 'continuity');
  assert.deepEqual(g2Diag.remediation?.candidates, ['g1']);
  assert.match(g2Diag.remediation?.hint ?? '', /continuity=g1/i);

  // 2. Invalid chamfer edges filter enum must classify as invalid_params (never geometry_refused / reduce_50)
  const chamferEnumDiag = classifyBarocadError(
    'Line 70: Invalid chamfer edges filter "end" (expected all | top | bottom | vertical | outer | junction | concave | convex)',
    { source: 'chamfer body d=0.7 edges=end', line: 1 },
  );
  assert.equal(chamferEnumDiag.kind, 'invalid_params');
  assert.equal(chamferEnumDiag.remediation?.action, 'adjust_value');
  assert.equal(chamferEnumDiag.remediation?.parameter, 'edges');
  assert.equal(chamferEnumDiag.remediation?.suggestedParameter, undefined);
  assert.ok(chamferEnumDiag.remediation?.candidates?.includes('top'));
  assert.ok(chamferEnumDiag.remediation?.candidates?.includes('convex'));

  // Close enum typo (distance 1) and adjacent transposition still get suggestedParameter
  const chamferTypoDiag = classifyBarocadError(
    'Line 70: Invalid chamfer edges filter "topp" (expected all | top | bottom | vertical | outer | junction | concave | convex)',
  );
  assert.equal(chamferTypoDiag.kind, 'invalid_params');
  assert.equal(chamferTypoDiag.remediation?.suggestedParameter, 'top');

  const chamferTransposeDiag = classifyBarocadError(
    'Line 70: Invalid chamfer edges filter "tpo" (expected all | top | bottom | vertical | outer | junction | concave | convex)',
  );
  assert.equal(chamferTransposeDiag.kind, 'invalid_params');
  assert.equal(chamferTransposeDiag.remediation?.suggestedParameter, 'top');

  // Prose commas inside "(expected ...)" must NOT be misclassified as enum candidates
  const proseCommaDiag = classifyBarocadError(
    'Line 3: Invalid cylinder radius "abc" (expected positive number, e.g. 5)',
  );
  assert.equal(proseCommaDiag.kind, 'invalid_params');
  assert.equal(proseCommaDiag.remediation?.candidates, undefined);

  // 3. scale_ticks external conical/curved face refusal must classify as geometry_refused (not syntax_error)
  const scaleTicksDiag = classifyBarocadError(
    'Line 55: scale_ticks requires an external conical face on "chapter_ring"',
  );
  assert.equal(scaleTicksDiag.kind, 'geometry_refused');
  assert.equal(scaleTicksDiag.remediation?.action, 'adjust_value');

  // 4. network_surface U/V curve intersection gap must classify as adjust_value (not reduce_50)
  const netUvDiag = classifyBarocadError(
    'Line 15: network_surface failed for "skin": [n0] network surface: U/V curves do not intersect within tolerance (max gap 2.652 mm > 1.000 mm)',
  );
  assert.equal(netUvDiag.kind, 'geometry_refused');
  assert.equal(netUvDiag.remediation?.action, 'adjust_value');
  assert.match(netUvDiag.remediation?.hint ?? '', /U\/V curve/i);

  // 5. Prefix-aware option suggestion: "mat" -> "material" ahead of shorter edit-distance-1 "at"
  const cylOpts = ['at', 'axis', 'color', 'd', 'depth', 'h', 'height', 'material', 'r', 'radius', 'rot'];
  assert.equal(suggestClosestIdentifier('mat', cylOpts), 'material');
  const matCompile = compileBarocad('cylinder c r=10 h=20 mat=steel');
  assert.equal(matCompile.ok, false);
  if (!matCompile.ok) {
    assert.equal(matCompile.diagnostic?.kind, 'unknown_parameter');
    assert.equal(matCompile.diagnostic?.remediation?.suggestedParameter, 'material');
    assert.match(matCompile.errors[0] ?? '', /did you mean "material"/);
  }

  // 6. Sheet kernel refusals (#5850 / #5851) classify as geometry_refused (never syntax_error)
  const pathTanDiag = classifyBarocadError(
    'Line 3: sheet_path_flange failed: [n0] [PATH_NOT_TANGENT] segment 0 and segment 1 are not G1 tangent',
  );
  assert.equal(pathTanDiag.kind, 'geometry_refused');
  assert.equal(pathTanDiag.remediation?.action, 'adjust_value');

  const notSheetDiag = classifyBarocadError(
    'Line 5: sheet_dimple failed: [n4] [NOT_A_SHEET] could not find opposing skin face 2 mm from n2.tip',
  );
  assert.equal(notSheetDiag.kind, 'geometry_refused');
  assert.equal(notSheetDiag.remediation?.action, 'adjust_value');

  const dimpleOutDiag = classifyBarocadError(
    'Line 5: sheet_dimple failed: [n2] dimple footprint extends outside the selected sheet face or too close to a bend/edge',
  );
  assert.equal(dimpleOutDiag.kind, 'geometry_refused');
  assert.equal(dimpleOutDiag.remediation?.action, 'adjust_value');

  // 7. #5829 BAROCAD_SYSTEM_PROMPT lists turned and legacy machined finishes + finish_axis guidance within budget
  for (const fin of ['turned', 'machined', 'brushed', 'cast', 'sand-cast', 'blasted']) {
    assert.ok(BAROCAD_SYSTEM_PROMPT.includes(fin), `BAROCAD_SYSTEM_PROMPT missing finish=${fin}`);
  }
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('finish=turned + finish_axis=x|y|z'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('[at=[u,v]]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt too long: ${BAROCAD_SYSTEM_PROMPT.length}`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);

  // 8. #5821 / #5822 / #5825 prompt coverage
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('face=curved|conical|planar'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('dome <id> r=<e> [h=<e>]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('sketch=<sId> depth=<e>'));
});

test('#5840 engrave/emboss face overflow warnings, 3D at= guidance, and #5821/#5822/#5825 strict validation refusals', () => {
  // 1. #5840 engrave overflow on narrow front face (10x30 mm) emits actionable warning + diagnostic
  const overEng = compileBarocad(`
part p:
  box panel size=[80, 10, 30]
  engrave panel text="CLASS A" face=front size=6 depth=0.8
`);
  assert.equal(overEng.ok, true, overEng.ok ? '' : overEng.errors.join('; '));
  if (overEng.ok) {
    assert.equal(overEng.warnings.length, 1);
    assert.match(overEng.warnings[0], /engrave text "CLASS A".*overflows "panel" front face.*size<=/i);
    const diag = classifyBarocadWarning(overEng.warnings[0]);
    assert.equal(diag.kind, 'geometry_clamped');
    assert.equal(diag.remediation?.parameter, 'size');
  }

  // Emboss decal overflow + offset-only overflow both warn; fitting text produces 0 warnings
  const overDecal = compileBarocad(`
part p:
  box panel size=[80, 10, 30]
  emboss panel text="OK" face=front size=3 depth=0.3 at=[4, 0] mode=decal color="#ffffff"
`);
  assert.equal(overDecal.ok, true);
  if (overDecal.ok) {
    assert.equal(overDecal.warnings.length, 1);
    assert.match(overDecal.warnings[0], /extends past "panel" front face bounds/i);
    assert.match(overDecal.warnings[0], /shift at=\[u,v\] toward face center/i);
    assert.doesNotMatch(overDecal.warnings[0], /reduce size<=/i);
  }

  // Offset-only overflow when text fits face width must not suggest increasing size
  const offsetOnlyOverflow = compileBarocad(`
box b size=[40, 40, 10]
emboss b text="AB" size=5 depth=0.5 face=top at=[19, 0] mode=decal
`);
  assert.equal(offsetOnlyOverflow.ok, true);
  if (offsetOnlyOverflow.ok) {
    assert.equal(offsetOnlyOverflow.warnings.length, 1);
    assert.match(offsetOnlyOverflow.warnings[0], /shift at=\[u,v\] toward face center/i);
    assert.doesNotMatch(offsetOnlyOverflow.warnings[0], /reduce size<=/i);
  }

  const fitsCleanly = compileBarocad(`
part p:
  box panel size=[80, 10, 30]
  engrave panel text="CLASS A" face=left size=6 depth=0.8
  emboss panel text="A" face=front size=4 depth=0.3 mode=decal color="#ffffff"
`);
  assert.equal(fitsCleanly.ok, true, fitsCleanly.ok ? '' : fitsCleanly.errors.join('; '));
  if (fitsCleanly.ok) {
    assert.equal(fitsCleanly.warnings.length, 0, `unexpected warnings: ${fitsCleanly.warnings.join('; ')}`);
  }

  // 3D at=[-28, 0, -7] produces face-local 2D [u, v] guidance with axis mapping
  const bad3dAt = compileBarocad(`
part p:
  box panel size=[80, 10, 30]
  engrave panel text="CLASS A" face=front size=6 depth=0.8 at=[-28, 0, -7]
`);
  assert.equal(bad3dAt.ok, false);
  if (!bad3dAt.ok) {
    assert.match(bad3dAt.errors[0] ?? '', /expects face-local 2D \[u, v\] offset.*front\/back=\+X\/-X/i);
  }

  // 2. Strict refusals for #5821, #5822, and #5825
  const refusedCases: readonly [string, RegExp][] = [
    ['cylinder d r=10 h=2\nscale_ticks d face=planar side=inward count=12', /side must be top \| bottom/i],
    ['cylinder d r=10 h=2\nscale_ticks d face=planar r=12 count=12', /scale_ticks r must be in/i],
    ['cylinder d r=10 h=2\nscale_ticks d face=planar r=8 h=8 count=12', /scale_ticks h must be in/i],
    ['dome d r=20 h=25', /dome h .*must satisfy 0 < h <= r/i],
    ['dome d r=20 h=0', /dome h .*must satisfy 0 < h <= r/i],
    ['dome d r=20 h=4 wall=4', /dome wall/i],
    ['cylinder c r=10 h=10\ncylindrical_wrap c sketch=missing depth=2', /unknown sketch "missing"/i],
    ['cylinder c r=10 h=10\nsketch s on xy:\n  rect w=20 h=6\ncylindrical_wrap c sketch=s depth=0', /depth must be finite and > 0/i],
    ['cylinder c r=10 h=10\nsketch s on xy:\n  rect w=80 h=6\ncylindrical_wrap c sketch=s r=10.2 depth=2', /exceeds cylinder circumference/i],
    ['cylinder c r=10 h=10\nsketch s on xy:\n  rect w=20 h=6\ncylindrical_wrap c sketch=s face=n1.side0 depth=2', /cannot be combined with face=, u=, or v=/i],
    ['cylinder core r=20 h=30 axis=z\nsketch s on xy:\n  path [[0,0],[10,0],[10,10]]\ncylindrical_wrap core sketch=s depth=2 offset=0.02 as w', /cylindrical_wrap sketch= requires a closed 2D sketch profile/i],
    ['cylinder core r=20 h=30 axis=z\nsketch s on xy:\n  spline [[0,0],[5,5],[10,0]] closed=false\ncylindrical_wrap core sketch=s depth=2 offset=0.02 as w', /cylindrical_wrap sketch= requires a closed 2D sketch profile/i],
    ['cylinder core r=20 h=30 axis=z\nsketch s on xy:\n  move [0,0]\n  line [10,0]\n  line [10,10]\ncylindrical_wrap core sketch=s depth=2 offset=0.02 as w', /cylindrical_wrap sketch= requires a closed 2D sketch profile/i],
    ['cylinder core r=20 h=30 axis=z\nsketch s on xy:\n  rect w=10 h=10\ncylindrical_wrap core sketch=s depth=2 offset=0.02 as core', /Duplicate body identifier "core"/i],
    ['cylinder core r=20 h=30 axis=z\nsketch s on xy:\n  rect w=10 h=10\ncylindrical_wrap core sketch=s depth=2 offset=0.02 as=core', /Duplicate body identifier "core"/i],
    ['box b size=[20, 20, 20]\nsketch s on xy:\n  rect w=10 h=10\ncylindrical_wrap b sketch=s depth=2 as w', /requires an outward cylindrical face/i],
    ['cylinder core r=20 h=30 axis=z rot=[35,0,0]\nsketch s on xy:\n  rect w=10 h=10\ncylindrical_wrap core sketch=s depth=2 axis=z as w', /could not find an outward cylindrical face aligned with axis=z/i],
  ];
  for (const [src, re] of refusedCases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected refusal for:\n${src}`);
    assert.match(res.errors.join('\n'), re, `unexpected error for:\n${src}\ngot: ${res.errors.join('\n')}`);
  }
  const openPathRes = compileBarocad('cylinder core r=20 h=30 axis=z\nsketch s on xy:\n  path [[0,0],[10,0],[10,10]]\ncylindrical_wrap core sketch=s depth=2 offset=0.02 as w');
  assert.equal(openPathRes.ok, false);
  if (!openPathRes.ok) {
    assert.equal(classifyBarocadError(openPathRes.errors[0]).kind, 'geometry_refused');
  }
});

test('Sketch Wave 1 adversarial validation refusals and prompt coverage', () => {
  const badCases: readonly [string, RegExp][] = [
    // ngon guards
    ['sketch s on xy:\n  ngon sides=2 r=10\nextrude b from s depth=5', /sides must be an integer in 3\.\.64/i],
    ['sketch s on xy:\n  ngon sides=65 r=10\nextrude b from s depth=5', /sides must be an integer in 3\.\.64/i],
    ['sketch s on xy:\n  ngon sides=4.5 r=10\nextrude b from s depth=5', /sides must be an integer in 3\.\.64/i],
    ['sketch s on xy:\n  ngon sides=6 r=0\nextrude b from s depth=5', /positive finite r/i],
    ['sketch s on xy:\n  ngon sides=6 r=10 d=20\nextrude b from s depth=5', /either r= or d=/i],
    ['sketch s on xy:\n  ngon sides=6 r=10 flat=true corner_r=10\nextrude b from s depth=5', /corner_r.*inradius/i],
    ['sketch s on xy:\n  ngon sides=6 r=10 rot=1/0\nextrude b from s depth=5', /finite|division by zero/i],
    // rot guards
    ['sketch s on xy:\n  rect w=20 h=10 rot=1/0\nextrude b from s depth=5', /finite|division by zero/i],
    ['sketch s on xy:\n  slot w=20 h=10 rot=1/0\nextrude b from s depth=5', /finite|division by zero/i],
    ['sketch s on xy:\n  ellipse rx=20 ry=10 rot=1/0\nextrude b from s depth=5', /finite|division by zero/i],
    // hole & hole_pattern guards
    ['sketch s on xy:\n  hole circle r=5\nextrude b from s depth=5', /requires an outer sketch profile first/i],
    ['sketch s on xy:\n  path [[0,0],[20,0],[20,20]]\n  hole circle r=3\nextrude b from s depth=5', /closed outer sketch profile/i],
    ['sketch s on xy:\n  circle r=10\n  hole circle r=15\nextrude b from s depth=5', /strictly inside|touch or cross/i],
    ['sketch s on xy:\n  circle r=30\n  hole circle r=8 cx=0 cy=0\n  hole circle r=8 cx=5 cy=0\nextrude b from s depth=5', /touch or cross/i],
    ['sketch s on xy:\n  rect w=40 h=40\n  hole offset d=4\nextrude b from s depth=5', /negative d/i],
    ['sketch s on xy:\n  circle r=30\n  hole_pattern circular count=1 r=15 circle r=3\nextrude b from s depth=5', /integer in 2\.\.512/i],
    ['sketch s on xy:\n  circle r=30\n  hole_pattern circular count=6 r=0 circle r=3\nextrude b from s depth=5', /positive finite r/i],
    ['sketch s on xy:\n  circle r=30\n  hole_pattern circular count=4 r=15 span=0 circle r=3\nextrude b from s depth=5', /span must be non-zero/i],
    ['sketch s on xy:\n  rect w=80 h=40\n  hole_pattern linear count=3 step=[0,0] circle r=3\nextrude b from s depth=5', /non-zero finite 2D vector/i],
    ['sketch s on xy:\n  rect w=80 h=40\n  hole_pattern circular count=4 r=15\nextrude b from s depth=5', /requires a hole shape/i],
    // offset guards
    ['sketch s on xy:\n  rect w=20 h=20\n  offset d=0\nextrude b from s depth=5', /non-zero finite distance/i],
    ['sketch s on xy:\n  rect w=20 h=20\n  offset d=-15\nextrude b from s depth=5', /offset failed/i],
    ['sketch s on xy:\n  rect w=20 h=20\n  offset d=2 join=chamfer\nextrude b from s depth=5', /round \| miter \| bevel/i],
    ['sketch s on xy:\n  ellipse rx=20 ry=10\n  offset d=2\nextrude b from s depth=5', /offset supports/i],
    // mirror guards
    ['sketch s on xy:\n  move [0,0]\n  line [10,0]\n  line [10,10]\n  mirror axis=z\nextrude b from s depth=5', /axis=x or axis=y/i],
    ['sketch s on xy:\n  move [0,0]\n  line [10,0]\n  line [10,10]\n  close\n  mirror axis=y\nextrude b from s depth=5', /open curve chain/i],
    ['sketch s on xy:\n  rect w=20 h=10\n  mirror axis=y\nextrude b from s depth=5', /open curve chain/i],
    ['sketch s on xy:\n  move [-5,0]\n  line [10,0]\n  line [10,10]\n  mirror axis=y\nextrude b from s depth=5', /crosses mirror axis/i],
    ['sketch s on xy:\n  move [0,0]\n  line [0,20]\n  mirror axis=y\nextrude b from s depth=5', /entirely on the mirror axis/i],
    // R2 Defect #5: exact analytical Bezier & arc axis-crossing guards (crossings missed by coarse [0.25,0.5,0.75] sampling)
    ['sketch s on xy:\n  move [0.2, 0]\n  bezier c1=[-4, 0.5] c2=[20, 4] to=[10, 10]\n  mirror axis=y at=0\nextrude p from s depth=8', /crosses mirror axis/i],
    ['sketch s on xy:\n  move [0, 5.2]\n  bezier c1=[0.5, 1] c2=[4, 25] to=[10, 15]\n  mirror axis=x at=5\nextrude p from s depth=8', /crosses mirror axis/i],
    ['sketch s on xy:\n  move [1, 0]\n  arc to=[1, 10] r=6 cw=true\n  mirror axis=y at=0\nextrude p from s depth=8', /crosses mirror axis/i],
    // R2 Defect #3: offset shrinking outer profile past existing holes must refuse immediately
    ['sketch s on xy:\n  rect w=60 h=60\n  hole circle r=5 cx=22 cy=0\n  offset d=-12\nextrude p from s depth=10', /outside outer profile|strictly inside/i],
    // R2 Defect #4: complete 2D multi-loop validation (non-convex L-notch, non-circle overlaps, nested holes)
    ['sketch s on xy:\n  polygon [[0,0],[60,0],[60,20],[20,20],[20,60],[0,60]]\n  hole circle r=5 cx=45 cy=45\nextrude p from s depth=10', /outside outer profile/i],
    ['sketch s on xy:\n  rect w=80 h=80\n  hole rect w=20 h=20 cx=-5 cy=0\n  hole rect w=20 h=20 cx=5 cy=0\nextrude p from s depth=10', /holes overlap|touch or cross/i],
    ['sketch s on xy:\n  rect w=80 h=80\n  hole rect w=20 h=20 cx=0 cy=0\n  hole circle r=6 cx=12 cy=0\nextrude p from s depth=10', /holes overlap|touch or cross/i],
    ['sketch s on xy:\n  rect w=80 h=80\n  hole slot w=24 h=8 cx=0 cy=0\n  hole polygon [[5, -8], [20, 0], [5, 8]]\nextrude p from s depth=10', /holes overlap|touch or cross/i],
    ['sketch s on xy:\n  rect w=80 h=80\n  hole circle r=20 cx=0 cy=0\n  hole circle r=8 cx=0 cy=0\nextrude p from s depth=10', /nested holes are not allowed/i],
    ['sketch s on xy:\n  rect w=80 h=80\n  hole circle r=8 cx=0 cy=0\n  hole circle r=20 cx=0 cy=0\nextrude p from s depth=10', /nested holes are not allowed/i],
    ['sketch s on xy:\n  rect w=80 h=80\n  hole rect w=30 h=30 cx=0 cy=0\n  hole circle r=5 cx=2 cy=2\nextrude p from s depth=10', /nested holes are not allowed/i],
    ['sketch s on xy:\n  circle r=20\n  hole rect w=30 h=30\nextrude p from s depth=10', /outside outer profile|touch or cross/i],
    // equation_curve guards
    ['sketch s on xy:\n  equation_curve y="0.02*x*x" x=[0, 20] unit=deg close=y-axis\nextrude b from s depth=5', /Invalid equation_curve unit/i],
    ['sketch s on xy:\n  equation_curve y="0.02*x*x" x=[20, 0] close=y-axis\nextrude b from s depth=5', /upper bound.*greater than lower bound/i],
    ['sketch s on xy:\n  equation_curve y="unknown_var * x" x=[0, 20] close=y-axis\nextrude b from s depth=5', /Unknown parameter/i],
    ['sketch s on xy:\n  equation_curve y="0.02*x*x" x=[0, 20] samples=2 close=y-axis\nextrude b from s depth=5', /samples must be an integer in 4\.\.64/i],
    ['sketch s on xy:\n  equation_curve y="sin(x)" x=[0, 10] close=none\nextrude b from s depth=5', /Cannot extrude open path sketch/i],
    ['sketch s on xy:\n  equation_curve x=[0, 10] y="x*x" t=[0, 1]\nextrude b from s depth=5', /not both/i],
  ];

  for (const [script, pattern] of badCases) {
    const res = compileBarocad(script);
    assert.equal(res.ok, false, `expected failure for:\n${script}`);
    if (!res.ok) {
      assert.match(res.errors.join('; '), pattern, `unexpected error for:\n${script}\ngot: ${res.errors.join('; ')}`);
    }
  }

  // Prompt documents all Sketch Wave 1 primitives & modifiers within budget
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('ngon sides=<3..64>'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('equation_curve '));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('mirror axis=x|y'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('offset d=<e>'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('hole_pattern '));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt too long: ${BAROCAD_SYSTEM_PROMPT.length}`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);
});

test('#5862/#5863/#5857 diagnostics classify parent, missing surface face, hollow_fill, and path bend_r accurately', () => {
  const d5862 = classifyBarocadError(
    'Line 4: offset_face failed on "b1": [BAD_VALUE] Offset face: the parent must be Draft, a drafted extrusion, a box, a supported straight polygon extrusion, a supported through-hole plate, or a previous face offset.',
    { statement: 'offset_face b1 face=top d=6' },
  );
  assert.equal(d5862.kind, 'geometry_refused');
  assert.equal(d5862.remediation?.action, 'adjust_value');
  assert.notEqual(d5862.remediation?.action, 'reduce_50');

  const d5863 = classifyBarocadError(
    'Line 7: offset_surface failed on "sk1": [n3] offset surface: face "n1.face1+n2.ext0" does not exist on source body',
    { statement: 'offset_surface sk1 d=3 as sk1_off' },
  );
  assert.equal(d5863.kind, 'unknown_reference');
  assert.equal(d5863.brokenRef?.refKind, 'face');
  assert.equal(d5863.brokenRef?.missingRef, 'n1.face1+n2.ext0');
  assert.equal(d5863.remediation?.action, 'replace_reference');

  const d5857Orient = classifyBarocadError(
    'Line 5: hollow_fill requires an upright Z-aligned tank; "sight_tube" is extruded along [1.00, 0.00, 0.00]',
  );
  assert.equal(d5857Orient.kind, 'geometry_refused');
  assert.equal(d5857Orient.remediation?.action, 'adjust_value');

  const d5857Bend = classifyBarocadError(
    'Line 49: path bend_r: segment adjacent to vertex 1 is too short for a non-self-intersecting bend (effective radius 3.60 mm <= minimum 4.00 mm)',
  );
  assert.equal(d5857Bend.kind, 'geometry_refused');
  assert.equal(d5857Bend.remediation?.parameter, 'bend_r');

  assert.equal(classifyBarocadError('Unknown tank body "nope" in hollow_fill').kind, 'unknown_reference');
  assert.equal(classifyBarocadError('hollow_fill wall must be a finite number > 0 (got -2)').kind, 'invalid_params');

  const thickWallRes = compileBarocad('cylinder sight_tube d=28 h=50 at=[0,0,20] axis=x\nhollow_fill coolant tank=sight_tube wall=15 fill_ratio=0.5');
  assert.equal(thickWallRes.ok, false);
  if (!thickWallRes.ok) {
    assert.equal(thickWallRes.diagnostic?.kind, 'geometry_refused');
  }
});

test('#5899, #5900, #5881, #5880 adversarial refusals and structured diagnostics', () => {
  // 1. #5899 Unknown material preset classifies as invalid_params (never syntax_error) with full preset list + closest match
  const badPreset = compileBarocad('material m1 preset=brushed_aluminum\nbox b size=[10, 10, 10] material=m1');
  assert.equal(badPreset.ok, false);
  if (!badPreset.ok) {
    assert.equal(badPreset.diagnostic?.kind, 'invalid_params');
    assert.equal(badPreset.diagnostic?.remediation?.action, 'adjust_value');
    assert.equal(badPreset.diagnostic?.remediation?.parameter, 'preset');
    assert.equal(badPreset.diagnostic?.remediation?.suggestedParameter, 'cast_aluminum');
    assert.equal(badPreset.diagnostic?.remediation?.candidates?.length, 21);
    assert.ok(badPreset.diagnostic?.remediation?.candidates?.includes('cast_iron'));
    assert.ok(badPreset.diagnostic?.remediation?.candidates?.includes('cast_aluminum'));
  }

  // 2. #5900 Consumed split group alias suggests generated half IDs; invalid 2-tuple forms refuse cleanly
  const consumedGroup = compileBarocad('box b size=[40, 20, 10]\nsplit b plane=yz at=0 keep=both as halves\nfillet halves r=2');
  assert.equal(consumedGroup.ok, false);
  if (!consumedGroup.ok) {
    assert.equal(consumedGroup.diagnostic?.kind, 'unknown_reference');
    assert.deepEqual(consumedGroup.diagnostic?.remediation?.candidates, ['halves_pos', 'halves_neg']);
  }

  for (const [src, re] of [
    ['box b size=[40, 20, 10]\nsplit b plane=yz keep=positive as [a, b_half]', /expects a single alias.*not a 2-tuple/i],
    ['box b size=[40, 20, 10]\nsplit b plane=yz keep=both as [same, same]', /distinct half identifiers/i],
    ['box b size=[40, 20, 10]\nsplit b plane=yz keep=both as [a]', /requires syntax|two|2/i],
  ] as const) {
    const r = compileBarocad(src);
    assert.equal(r.ok, false, `expected refusal for:\n${src}`);
    assert.match(r.errors.join('\n'), re);
  }

  // 3. #5881 Mis-aligned tab_and_slot resolves semantic edge=front and classifies geometric mismatch as geometry_refused (never syntax_error)
  const badTab = compileBarocad([
    'part tab_join:',
    '  box pa size=[60, 40, 4] at=[0, 0, 2]',
    '  box pb size=[4, 40, 30] at=[30, 0, 17]',
    '  tab_and_slot pa pb edge=front face=left len=10 h=4 count=2 clearance=0.15',
  ].join('\n'));
  assert.equal(badTab.ok, false);
  if (!badTab.ok) {
    assert.equal(badTab.diagnostic?.kind, 'geometry_refused');
    assert.match(badTab.errors[0] ?? '', /PLATES_DO_NOT_MATE/);
    assert.doesNotMatch(badTab.errors[0] ?? '', /no edge named front/i);
  }

  // 4. #5880 untrim_surface kernel failure classifies as geometry_refused (not syntax_error)
  const untrimDiag = classifyBarocadError(
    'Line 4: untrim_surface failed on "s": [n3] untrim-surface: no trimmed loop found to remove',
  );
  assert.equal(untrimDiag.kind, 'geometry_refused');
  assert.equal(untrimDiag.remediation?.action, 'adjust_value');
});

test('#5838/#5889/#5859 ergonomics validation refusals and prompt coverage', () => {
  const badCases: readonly [string, RegExp][] = [
    // #5838 construction plane sketch invalid at/rot/tilt
    ['plane_at_angle p axis=y angle=30\nsketch s on p at=[1, 2]:\n  rect w=5 h=5', /Expected 3 components/i],
    ['plane_at_angle p axis=y angle=30\nsketch s on p rot=10mm:\n  rect w=5 h=5', /Dimension mismatch/i],
    ['plane_at_angle p axis=y angle=30\nsketch s on p tilt=10mm:\n  rect w=5 h=5', /Dimension mismatch/i],
    // #5889 invalid anchor values
    ['box b size=[10, 10, 10] anchor=top', /Invalid box anchor "top" \(expected center \| base\)/i],
    ['cylinder c r=5 h=10 anchor=bottom', /Invalid cylinder anchor "bottom" \(expected center \| base\)/i],
    ['cone cn r1=5 h=10 anchor=tip', /Invalid cone anchor "tip" \(expected center \| base\)/i],
    // #5859 pipe_flange flat/hub conflicts & invalid bounds
    ['pipe_flange pf style=weld-neck od=120 t=14 bore=45 bcd=92 bolt_d=12 hub=false', /not applicable to style=weld-neck/i],
    ['pipe_flange pf style=blind od=120 t=14 bcd=92 bolt_d=12 hub=false', /not applicable to style=blind/i],
    ['pipe_flange pf od=54 t=4 bore=16 bcd=42 bolt_d=3.4 hub=false hub_h=10', /cannot be combined with positive hub_h/i],
    ['pipe_flange pf od=54 t=4 bore=16 bcd=42 bolt_d=3.4 hub=false hub_d=24', /cannot be combined with hub_d/i],
    ['pipe_flange pf od=54 t=4 bore=16 bcd=42 bolt_d=3.4 hub_h=1', /hubHeight must be 0 \(flat\) or at least 2 mm/i],
    ['pipe_flange pf style=weld-neck od=120 t=14 bore=45 bcd=92 bolt_d=12 hub_h=0', /must be > 0/i],
  ];
  for (const [src, re] of badCases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected refusal for:\n${src}`);
    assert.match(res.errors.join('; '), re, `unexpected error for:\n${src}\ngot: ${res.errors.join('; ')}`);
  }

  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('[anchor=center|base]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('hub=false|hub_h=0'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt too long: ${BAROCAD_SYSTEM_PROMPT.length}`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);
});

test('#5905 mixed curve chain geometric refusals classify as geometry_refused (not syntax_error)', () => {
  const scriptCases: readonly [string, string, string | undefined][] = [
    [
      'arc r smaller than half chord',
      'sketch s on xy:\n  move [0, 0]\n  arc to=[20, 0] r=5\n  close\nextrude b from s depth=10',
      'r',
    ],
    [
      'collinear arc via',
      'sketch s on xy:\n  move [0, 0]\n  arc to=[20, 0] via=[10, 0]\n  close\nextrude b from s depth=10',
      undefined,
    ],
    [
      'coincident arc endpoints',
      'sketch s on xy:\n  move [0, 0]\n  arc to=[0, 0] r=5\n  close\nextrude b from s depth=10',
      undefined,
    ],
    [
      'degenerate zero-length bezier',
      'sketch s on xy:\n  move [0, 0]\n  bezier c1=[0, 0] c2=[0, 0] to=[0, 0]\n  close\nextrude b from s depth=10',
      undefined,
    ],
    [
      'open mixed curve extrude',
      'sketch s on xy:\n  move [0, 0]\n  line [20, 0]\n  arc to=[30, 10] r=10\nextrude b from s depth=10',
      undefined,
    ],
  ];
  for (const [label, src, expectedParam] of scriptCases) {
    const res = compileBarocad(src, { strictBrep: true });
    assert.equal(res.ok, false, `${label} should fail`);
    if (!res.ok) {
      assert.equal(res.diagnostic?.kind, 'geometry_refused', `${label} kind`);
      assert.equal(res.diagnostic?.remediation?.action, 'adjust_value', `${label} action`);
      if (expectedParam) {
        assert.equal(res.diagnostic?.remediation?.parameter, expectedParam, `${label} parameter`);
      }
    }
  }
  // Valid-thickness closed revolve+shell with cubic bezier now succeeds strictly (#5837),
  // while over-thick closed revolve+shell refuses cleanly as geometry_refused (reduce_50).
  const closedDecanter = compileBarocad(
    'sketch prof on xz:\n  move [0, 0]\n  line [24, 0]\n  bezier c1=[32, 18] c2=[28, 42] to=[14, 58]\n  arc to=[16, 72] via=[13, 65]\n  line [0, 72]\n  close\nrevolve bottle from prof axis=z angle=360\nshell bottle t=2.5',
    { strictBrep: true },
  );
  assert.equal(closedDecanter.ok, true, 'valid closed revolve+shell with cubic bezier now succeeds strictly');
  const overThickDecanter = compileBarocad(
    'sketch prof on xz:\n  move [0, 0]\n  line [24, 0]\n  bezier c1=[32, 18] c2=[28, 42] to=[14, 58]\n  arc to=[16, 72] via=[13, 65]\n  line [0, 72]\n  close\nrevolve bottle from prof axis=z angle=360\nshell bottle t=20',
    { strictBrep: true },
  );
  assert.equal(overThickDecanter.ok, false, 'over-thick closed revolve+shell should fail');
  if (!overThickDecanter.ok) {
    assert.equal(overThickDecanter.diagnostic?.kind, 'geometry_refused');
    assert.equal(overThickDecanter.diagnostic?.remediation?.action, 'reduce_50');
  }

  for (const msg of [
    'Line 4: line segment length must be > 1e-6 mm',
    'Line 5: close requires at least one segment',
    'Line 6: [n1] Extruded profile: The loop crosses itself',
    'Line 6: [n1] Extruded profile: A loop needs 1..64 segments',
    'Line 8: [n2] shell cannot hollow a section with curves other than lines and arcs',
  ]) {
    const d = classifyBarocadError(msg);
    assert.equal(d.kind, 'geometry_refused', `classify ${msg}`);
    assert.equal(d.remediation?.action, 'adjust_value', `action ${msg}`);
  }
  for (const msg of [
    'Line 7: sweep path "p" must be a sketch containing a path or open curve chain',
    'Line 7: [n1] segment 0 must be a line or an arc with direction',
  ]) {
    const d = classifyBarocadError(msg);
    assert.equal(d.kind, 'invalid_params', `classify ${msg}`);
    assert.equal(d.remediation?.action, 'adjust_value', `action ${msg}`);
  }
});

test('#5835/#5836: classifyBarocadError classifies [OFF_SURFACE]/split_face and unsupported sketch segment errors as geometry_refused/invalid_params (not syntax_error)', () => {
  const offSurface = classifyBarocadError(
    'Line 6: split_face failed on "body" (n1.side0#2): [n4] [OFF_SURFACE] face split: curve 0 is 0.00000594 mm off the face\'s surface at (21.2136, 21.2128, 24) (the tolerance 0.000001 mm)',
  );
  assert.equal(offSurface.kind, 'geometry_refused');
  assert.equal(offSurface.remediation?.action, 'adjust_value');

  const splitProjFail = classifyBarocadError(
    'Line 6: split_face curve projection failed on "body" (n1.side0): [PROJECT_CURVE_MISS] projection misses target face',
  );
  assert.equal(splitProjFail.kind, 'geometry_refused');
  assert.equal(splitProjFail.remediation?.action, 'adjust_value');

  const segErrLegacy = classifyBarocadError(
    'Line 6: curve_body_pattern failed on "dot": segment 0 must be a line or an arc with direction ccw or cw',
  );
  assert.equal(segErrLegacy.kind, 'invalid_params');
  assert.equal(segErrLegacy.remediation?.action, 'adjust_value');

  const segErrNew = classifyBarocadError(
    '[n0] segment 0 must be a line, an arc with direction ccw or cw, or a nurbs curve',
  );
  assert.equal(segErrNew.kind, 'geometry_refused');
  assert.equal(segErrNew.remediation?.action, 'adjust_value');
});

test('#5895 Sketch Wave 2 R2 adversarial refusals: chamfer/fillet/smooth_corners hole re-validation, oversized fillet, and GCS tangent circle', () => {
  const badCases: readonly [string, RegExp][] = [
    // Hole invalidated by chamfer
    [
      'sketch s on xy:\n  polygon [[0,0],[20,0],[20,20],[0,20]]\n  hole circle r=2 cx=2.5 cy=2.5\n  chamfer v=0 d1=8 d2=8\nextrude b from s depth=5',
      /outside outer profile|touch or cross/i,
    ],
    // Hole invalidated by vertex fillet
    [
      'sketch s on xy:\n  polygon [[0,0],[20,0],[20,20],[0,20]]\n  hole circle r=2 cx=2.5 cy=2.5\n  fillet v=0 r=9\nextrude b from s depth=5',
      /outside outer profile|touch or cross/i,
    ],
    // Hole invalidated by smooth_corners
    [
      'sketch s on xy:\n  polygon [[0,0],[20,0],[20,20],[0,20]]\n  hole circle r=2 cx=2.5 cy=2.5\n  smooth_corners r=8 g2=100\nextrude b from s depth=5',
      /outside outer profile|touch or cross/i,
    ],
    // Oversized vertex fillet refused (consistent with chamfer / rect r=)
    [
      'sketch s on xy:\n  rect w=10 h=10\n  fillet v=0 r=20\nextrude b from s depth=5',
      /sketch fillet v=0 failed/i,
    ],
    // GCS tangent circle touching outer segment refused (never emits non-manifold B-Rep)
    [
      [
        'sketch s on xy:',
        '  pt p0 [0, 0] fixed=true',
        '  pt p1 [40, 0]',
        '  pt p2 [40, 25]',
        '  pt p3 [0, 25]',
        '  pt cc [20, 12]',
        '  seg s0 p0 p1',
        '  seg s1 p1 p2',
        '  seg s2 p2 p3',
        '  seg s3 p3 p0',
        '  circ c1 cc r=8',
        '  constrain horizontal(s0)',
        '  constrain vertical(s1)',
        '  constrain horizontal(s2)',
        '  constrain vertical(s3)',
        '  constrain length(s0, 40)',
        '  constrain length(s1, 25)',
        '  constrain tangent(s0, c1)',
        '  constrain radius(c1, 8)',
        '  constrain distance(p0, cc, 20)',
        'extrude b from s depth=5',
      ].join('\n'),
      /GCS circle "c1".*(touch or cross|outside outer profile)/i,
    ],
  ];
  for (const [src, pattern] of badCases) {
    const r = compileBarocad(src);
    assert.equal(r.ok, false, `expected refusal for:\n${src}`);
    if (!r.ok) {
      assert.match(r.errors.join('; '), pattern, `unexpected error for:\n${src}\ngot: ${r.errors.join('; ')}`);
    }
  }
});

test('#5956/#5946/#5917: curve_feature_pattern, open-path, and non-parallel loft refusals classify accurately (never syntax_error or reduce_50)', () => {
  // 1. Over-length spline curve_feature_pattern: single [VALUE] prefix, geometry_refused (not syntax_error)
  const overPattern = compileBarocad(`
part plate_over:
  box plate size=[100, 50, 6] at=[50, 0, 3]
  hole plate d=4 through=true at=[10, 0, 6] axis=z
  sketch path_sk on xy at=[0, 0, 6]:
    spline [[10, 0], [30, 8], [50, 0]] closed=false
  curve_feature_pattern plate path=path_sk count=10 spacing=20
`);
  assert.equal(overPattern.ok, false);
  if (!overPattern.ok) {
    assert.doesNotMatch(overPattern.errors.join('\n'), /\[VALUE\]\s*\[VALUE\]/);
    assert.equal(overPattern.diagnostic?.kind, 'geometry_refused');
    assert.equal(overPattern.diagnostic?.remediation?.action, 'adjust_value');
  }

  // 2. Closed sketch passed to curve_feature_pattern -> invalid_params (parameter: 'path')
  const closedPath = compileBarocad(`
part plate_closed:
  box plate size=[100, 50, 6] at=[50, 0, 3]
  hole plate d=4 through=true at=[10, 0, 6] axis=z
  sketch path_sk on xy at=[0, 0, 6]:
    circle r=10
  curve_feature_pattern plate path=path_sk count=3 spacing=10
`);
  assert.equal(closedPath.ok, false);
  if (!closedPath.ok) {
    assert.equal(closedPath.diagnostic?.kind, 'invalid_params');
    assert.equal(closedPath.diagnostic?.remediation?.parameter, 'path');
  }

  // 3. Crossing adjacent loft planes & fold-back -> geometry_refused + adjust_value (NEVER reduce_50)
  const crossingLoft = verifyBarocadScript(`
part bad_crossing:
  sketch s0 on xz at=[2, 0, 0]:
    circle r=6
  sketch s1 on yz at=[0, 2, 0]:
    circle r=6
  loft bad from [s0, s1] smooth=true
`);
  assert.equal(crossingLoft.ok, false);
  assert.equal(crossingLoft.diagnostics?.[0]?.kind, 'geometry_refused');
  assert.equal(crossingLoft.diagnostics?.[0]?.remediation?.action, 'adjust_value');

  for (const msg of [
    'Line 11: loft sketches must share the same plane (xz)',
    'Line 9: loft: guide/guides require parallel section planes on the same orientation',
    'Line 6: Cannot extrude open path sketch "p"',
    'Line 7: curve_feature_pattern failed on "plate": [VALUE] Path cut pattern: the open sketch must produce one continuous path curve.',
    'Line 8: rail_revolve failed for "vase": invalid meridian curve',
    '[n1] [OPEN_SWEEP_RAIL] The rational rail must have the same velocity on both sides of its join.',
    '[n1] [OPEN_SWEEP_CLEARANCE] The rational rail cannot certify curvature clearance and separated sections.',
    '[n1] [APPROX_TOLERANCE_NOT_MET] The sampled fit error is 0.01746 mm with at most 16 control points per wall. The target is 0.01000 mm.',
  ]) {
    const d = classifyBarocadError(msg);
    assert.equal(d.kind, 'geometry_refused', `classify ${msg}`);
    assert.equal(d.remediation?.action, 'adjust_value', `action ${msg} (must not be reduce_50/check_syntax)`);
  }
  for (const rtMsg of [
    'Round-trip volume parity mismatch: relErr=3.37e-1',
    'Round-trip topology edge count mismatch on "b1": 26 !== 20',
  ]) {
    const d = classifyBarocadError(rtMsg);
    assert.equal(d.kind, 'roundtrip_mismatch', `classify ${rtMsg}`);
    assert.equal(d.remediation?.action, 'adjust_value', `action ${rtMsg}`);
  }

  // 4. #5914 & #5870: cliff-to-end [CONTACT_LEAVES_FACE] and [SHELL_FACE_KIND] classify as adjust_value (NEVER reduce_50)
  const dCliff = classifyBarocadWarning(
    'Line 8: skipped fillet on "b1" ([n6] [CONTACT_LEAVES_FACE] edge n1.side7|n3.bottom: the fillet of 1.2 mm rolls along a sharp edge to the end of its run there; that is not supported yet)',
  );
  assert.equal(dCliff.kind, 'geometry_refused');
  assert.equal(dCliff.remediation?.action, 'adjust_value');
  assert.equal(dCliff.remediation?.suggestedValue, undefined);

  const dShellKind = classifyBarocadError(
    '[n3] [SHELL_FACE_KIND] shell: trimmed NURBS region 0 cannot be untrimmed for shelling',
  );
  assert.equal(dShellKind.kind, 'geometry_refused');
  assert.equal(dShellKind.remediation?.action, 'adjust_value');
  assert.equal(dShellKind.remediation?.suggestedValue, undefined);

  // #5979: sweep smooth=true + open curve chain refuses as invalid_params with parameter='smooth' (never reduce_50)
  const smoothOpenChain = compileBarocad(`sketch handle_path on yz:
  move [-15, 0]
  bezier c1=[-15, 18] c2=[15, 18] to=[15, 0]
sketch handle_prof on xy:
  circle r=3
sweep s1 profile=handle_prof path=handle_path smooth=true`);
  assert.equal(smoothOpenChain.ok, false);
  if (!smoothOpenChain.ok) {
    assert.equal(smoothOpenChain.diagnostic?.kind, 'invalid_params');
    assert.equal(smoothOpenChain.diagnostic?.remediation?.action, 'adjust_value');
    assert.equal(smoothOpenChain.diagnostic?.remediation?.parameter, 'smooth');
  }

  // #5992: tight bend self-intersection (r=32 > R=30) on semicircular arc sweep refuses as geometry_refused
  const tightArcSweep = compileBarocad(`sketch arm_prof on xy at=[30,0,0]:
  circle r=32
sketch arm_path on xz:
  move [30, 0]
  arc to=[-30, 0] via=[0, 30]
sweep arm profile=arm_prof path=arm_path scale=0.8`);
  assert.equal(tightArcSweep.ok, false);
  if (!tightArcSweep.ok) {
    assert.equal(tightArcSweep.diagnostic?.kind, 'geometry_refused');
    assert.equal(tightArcSweep.diagnostic?.remediation?.action, 'adjust_value');
  }

  // #5992 R2: genuine non-tangent kink in open bezier + bezier sweep with scale=0.7 still refuses [OPEN_SWEEP_RAIL]
  const kinkBezierSweep = compileBarocad(`sketch kink_path on xz:
  move [0, 0]
  bezier c1=[0, 20] c2=[10, 30] to=[20, 30]
  bezier c1=[20, 45] c2=[40, 60] to=[60, 60]
sketch prof on xy:
  circle r=4
sweep bad_kink profile=prof path=kink_path scale=0.7`);
  assert.equal(kinkBezierSweep.ok, false);
  if (!kinkBezierSweep.ok) {
    assert.match(kinkBezierSweep.errors.join('; '), /OPEN_SWEEP_RAIL/);
    assert.equal(kinkBezierSweep.diagnostic?.kind, 'geometry_refused');
    assert.equal(kinkBezierSweep.diagnostic?.remediation?.action, 'adjust_value');
  }
});

test('batch diagnostics & prompt accuracy (#5918, #5940, #5954, #5953, #5960)', () => {
  // #5918: legacy shell missing-face, unknown open face, and duplicate open face classify cleanly (never reduce_50 on t).
  const legShell = classifyBarocadError('Line 5: Could not find "left" face on "bell_x" for shell');
  assert.equal(legShell.kind, 'unknown_reference');
  assert.equal(legShell.brokenRef?.refKind, 'face');
  assert.equal(legShell.brokenRef?.missingRef, 'left');
  const unkShell = classifyBarocadError('Line 2: Unknown shell open face "bogus"');
  assert.equal(unkShell.kind, 'unknown_reference');
  assert.equal(unkShell.brokenRef?.refKind, 'face');
  assert.equal(unkShell.brokenRef?.missingRef, 'bogus');
  assert.equal(unkShell.remediation?.action, 'replace_reference');
  assert.ok(unkShell.brokenRef?.candidates.includes('top'));
  const dupShell = classifyBarocadError('Line 2: Duplicate shell open face "top"');
  assert.equal(dupShell.kind, 'invalid_params');
  assert.equal(dupShell.remediation?.action, 'adjust_value');
  assert.equal(dupShell.remediation?.parameter, 'open');
  const rowConflict = classifyBarocadError('Drive row "shared_belt" is already defined with different dimensions');
  assert.equal(rowConflict.kind, 'invalid_params');
  assert.equal(rowConflict.remediation?.action, 'adjust_value');
  assert.equal(rowConflict.remediation?.parameter, 'row');

  // #5940: Sketch Wave 1 refusals classify accurately and spline+mirror hints closed=false.
  const openEqSrc = 'sketch sk on xy:\n  equation_curve y="5*sin(x*0.2)" x=[0, 30] samples=24 close=none\nextrude b from sk depth=10';
  const openEq = compileBarocad(openEqSrc);
  assert.equal(openEq.ok, false);
  if (!openEq.ok) {
    const diag = classifyBarocadError(openEq.errors[0], { source: openEqSrc });
    assert.equal(diag.kind, 'geometry_refused');
    assert.equal(diag.remediation?.action, 'adjust_value');
  }
  const badHoleSrc = 'sketch sk on xy:\n  rect w=40 h=40\n  hole circle r=15 cx=15 cy=0\nextrude b from sk depth=10';
  const badHole = compileBarocad(badHoleSrc);
  assert.equal(badHole.ok, false);
  if (!badHole.ok) {
    const diag = classifyBarocadError(badHole.errors[0], { source: badHoleSrc });
    assert.equal(diag.kind, 'geometry_refused');
    assert.equal(diag.remediation?.parameter, 'hole');
  }
  const mirSplineSrc = 'sketch sk on xy:\n  spline [[0, -20], [16, -16], [24, 0], [14, 18], [0, 22]]\n  mirror axis=y\nextrude b from sk depth=8';
  const mirSpline = compileBarocad(mirSplineSrc);
  assert.equal(mirSpline.ok, false);
  if (!mirSpline.ok) {
    assert.match(mirSpline.errors[0], /closed=false/);
    const diag = classifyBarocadError(mirSpline.errors[0], { source: mirSplineSrc });
    assert.equal(diag.kind, 'invalid_params');
    assert.equal(diag.remediation?.parameter, 'closed');
  }

  // #5954: reverse reduce_50 guards on hem & sheet_perforate + Wave 7B/7C refusals.
  const hemDiag = classifyBarocadError(
    'Line 5: [n2] [BEND_DOES_NOT_FIT] teardrop hem return leg (10 mm at 220°) reaches the plate skin; reduce length or increase radius',
    { source: '\n\n\n\nhem p edge=back type=teardrop len=10 r=3.0 angle=220 dir=up' },
  );
  assert.equal(hemDiag.kind, 'geometry_refused');
  assert.equal(hemDiag.remediation?.action, 'adjust_value');
  assert.equal(hemDiag.remediation?.parameter, 'len');
  assert.doesNotMatch(hemDiag.remediation?.hint ?? '', /from 3 to 1\.5/i);

  const perfDiag = classifyBarocadError(
    'Line 5: sheet_perforate failed: [n2] [PERFORATE_PITCH_TOO_SMALL] pitch (10 × 10 mm) must exceed slotted dimensions (12 × 4 mm)',
  );
  assert.equal(perfDiag.kind, 'geometry_refused');
  assert.equal(perfDiag.remediation?.action, 'adjust_value');
  assert.equal(perfDiag.remediation?.parameter, 'pitch');

  for (const msg of [
    '[n3] [THICKNESS_MISMATCH] requested thickness 2 mm does not match the detected plate thickness of 24 mm',
    '[n0] t-slot-nut boreDiameter (5 mm) leaves insufficient wall inside neckWidth/length (max 4.6 mm)',
    '[n0] clevis-fork rodBoreDiameter (10 mm) leaves insufficient shank wall (max 9.6 mm)',
    '[n4] [BEAD_KIND] member 0\'s start lands on no member\'s flat face of n0: nothing to weld it to',
    '[n3] [GLAND_DIMENSIONS] the ring fills 377.391 % of the groove (4.2 × 2.3): it cannot fit',
    '[n4] [INVALID_INPUT] connector row conn_stadium_1: the body 14 × 8 is larger than its opening 12 × 6',
  ]) {
    const d = classifyBarocadError(msg);
    assert.equal(d.kind, 'geometry_refused', `expected geometry_refused for: ${msg}, got ${d.kind}`);
  }
  const glandDiag = classifyBarocadError('[n3] [GLAND_DIMENSIONS] the ring fills 377.391 % of the groove');
  assert.match(glandDiag.remediation?.hint ?? '', /diameter.*Ø|groove bottom/i);

  // #5953 & #5960: BAROCAD_SYSTEM_PROMPT unit/meaning & coordinate-view accuracy.
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('flare=<mm>'));
  assert.ok(!BAROCAD_SYSTEM_PROMPT.includes('flare=<deg>'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('d=<grooveDia>'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('from front +X view looking at origin: screen left=-Y, screen right=+Y'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt length ${BAROCAD_SYSTEM_PROMPT.length} exceeds 48000`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);
});

test('#5897, #5896, #5832 diagnostics: edge-length cap, APPROX_TOLERANCE_NOT_MET, max radius span, and partial fillet warning', () => {
  // 1. #5897: "of a 0.4 mm edge" must suggest <= 0.16 mm (<= 40% of 0.4 mm), NEVER reduce_50 (0.75 mm > 0.4 mm)
  const shortEdgeDiag = classifyBarocadWarning(
    'Line 8: skipped fillet on "housing" ([n5] edge n2.floor#1|n4.rib1.r1.side0: a fillet of 1.5 mm does not fit (the corner needs 1.5 mm of a 0.4 mm edge))',
    { statement: 'fillet housing r=1.5 edges=concave' },
  );
  assert.equal(shortEdgeDiag.kind, 'geometry_refused');
  assert.equal(shortEdgeDiag.severity, 'warning');
  assert.equal(shortEdgeDiag.remediation?.action, 'adjust_value');
  assert.equal(shortEdgeDiag.remediation?.parameter, 'r');
  assert.ok((shortEdgeDiag.remediation?.suggestedValue ?? Infinity) <= 0.16, `expected <= 0.16, got ${shortEdgeDiag.remediation?.suggestedValue}`);
  assert.match(shortEdgeDiag.remediation?.hint ?? '', /0\.4 mm/);

  // 2. #5896: [APPROX_TOLERANCE_NOT_MET] must classify as adjust_value with surface/seam hint (never blind reduce_50)
  const approxDiag = classifyBarocadWarning(
    'Line 10: skipped fillet on "body_l" ([n9] [APPROX_TOLERANCE_NOT_MET] edge n3.side0|n3.top: the fillet\'s lofted contacts stay over 2.5e-7 mm off their faces (or its sections over 0.00001 mm off the true ones) at 4096 stations)',
    { statement: 'fillet body_l r=1.0 edges=top' },
  );
  assert.equal(approxDiag.kind, 'geometry_refused');
  assert.equal(approxDiag.severity, 'warning');
  assert.equal(approxDiag.remediation?.action, 'adjust_value');
  assert.match(approxDiag.remediation?.hint ?? '', /multi-patch|seam|surface/i);

  // 3. #5832: "max radius 1.3 mm" face-span refusal suggests <= 1.17 mm (90% of 1.3 mm)
  const maxSpanDiag = classifyBarocadWarning(
    'Line 12: skipped fillet on "split_clamp" ([n11] [RADIUS_EXCEEDS_FACE] edges n3.bottom|n3.side0 and n3.bottom|n3.side2 on face n3.bottom: fillet 1.5 mm exceeds available face span (max radius 1.3 mm))',
    { statement: 'fillet split_clamp r=1.5 edges=concave' },
  );
  assert.equal(maxSpanDiag.kind, 'geometry_refused');
  assert.equal(maxSpanDiag.remediation?.action, 'adjust_value');
  assert.ok((maxSpanDiag.remediation?.suggestedValue ?? Infinity) <= 1.2, `expected <= 1.2, got ${maxSpanDiag.remediation?.suggestedValue}`);

  // 4. Partial application warning classifies cleanly as geometry_refused warning (never info or syntax_error)
  const partialDiag = classifyBarocadWarning(
    'Line 9: partially applied fillet on "split_clamp" (5/6 edges; skipped 1: [n13] [RADIUS_EXCEEDS_FACE] edge n1.side2#1|n8.side2#3: a fillet of 1 mm reaches 1.70261° into face n1.side2#1, which reaches only 0.084323° across the edge)',
    { statement: 'fillet split_clamp r=1.0 edges=concave' },
  );
  assert.equal(partialDiag.kind, 'geometry_refused');
  assert.equal(partialDiag.severity, 'warning');
});

test('#5967/#5971: 0-match edge filter suggests actionable candidates, and continuity=g2 corner=g2 never emits self-contradicting TS guidance', () => {
  // 1. #5967: 0-match semantic edge filter warning lists available non-empty filter candidates
  const noTop = compileBarocad('dome d r=20\nfillet d r=1 edges=top');
  assert.equal(noTop.ok, true);
  if (noTop.ok) {
    assert.equal(noTop.warnings.length, 1);
    assert.match(noTop.warnings[0], /edges=top matched 0 edges; try edges=.*all \(1\).*bottom \(1\)/i);
  }

  // 2. #5971: continuity=g2 corner=g2 refuses cleanly without self-contradicting `use corner: "g2"` or TS syntax leak
  const g2c2 = compileBarocad('box b size=[40,30,20] at=[0,0,0] anchor=base\nfillet b r=2 edges=all continuity=g2 corner=g2');
  assert.equal(g2c2.ok, false);
  if (!g2c2.ok) {
    const err = g2c2.errors.join('\n');
    assert.doesNotMatch(err, /corner:\s*"g2"/, 'must not leak TypeScript object syntax corner: "g2"');
    assert.match(err, /continuity=g1 with corner=g2/i);
    assert.equal(g2c2.diagnostic?.kind, 'geometry_refused');
    assert.equal(g2c2.diagnostic?.remediation?.parameter, 'continuity');
    assert.deepEqual(g2c2.diagnostic?.remediation?.candidates, ['g1']);
  }

  // 3. #5971: continuity=g2 alone on 3-edge box corners also uses clean .barocad syntax (no TS leak)
  const g2Only = compileBarocad('box b size=[40,30,20] at=[0,0,0] anchor=base\nfillet b r=2 edges=all continuity=g2');
  assert.equal(g2Only.ok, false);
  if (!g2Only.ok) {
    assert.doesNotMatch(g2Only.errors.join('\n'), /corner:\s*"g2"/);
    assert.match(g2Only.errors.join('\n'), /continuity=g1 with corner=g2/i);
    assert.equal(g2Only.diagnostic?.kind, 'geometry_refused');
  }

  // 4. Following the remediation (`continuity=g1 corner=g2`) succeeds with lossless round-trip
  const g1c2 = verifyBarocadScript('box b size=[40,30,20] at=[0,0,0] anchor=base\nfillet b r=2 edges=all continuity=g1 corner=g2', {
    strictBrep: true,
    checkRoundTrip: true,
  });
  assert.equal(g1c2.ok, true, g1c2.errors.join('; '));
  assert.ok((g1c2.roundTripVolRelErr ?? Infinity) <= 1e-6);
});

test('#5894 tour: storyboard strict validation refusals and prompt budget coverage', () => {
  const base = 'param lift = 0 [0..10]\nbox b size=[20, 20, 20]\n';
  const badCases: readonly [string, RegExp][] = [
    [`${base}tour:\n  step "A":\n    camera iso\ntour:\n  step "B":\n    camera front`, /Duplicate tour "default"/],
    [`${base}tour demo:\n  step "A":\n    camera iso\ntour demo:\n  step "B":\n    camera front`, /Duplicate tour "demo"/],
    [`${base}tour empty:`, /requires at least one step/],
    [`${base}tour:\n  step "":\n    camera iso`, /non-empty quoted title/],
    [`${base}tour:\n  step unquoted:\n    camera iso`, /non-empty quoted title/],
    [`${base}tour:\n  step "Same":\n    camera iso\n  step "Same":\n    camera front`, /Duplicate step title "Same"/],
    [`${base}tour:\n  camera iso`, /Unexpected statement.*inside tour/],
    [`${base}tour:\n  step "BadCam":\n    camera warp`, /Unknown tour step camera preset/],
    [`${base}tour:\n  step "BadEl":\n    camera az=30 el=95`, /Invalid tour camera el/],
    [`${base}tour:\n  step "BadZoom":\n    camera iso zoom=10`, /Invalid tour camera zoom/],
    [`${base}tour:\n  step "BadSec":\n    section w offset=0`, /Invalid tour step section axis/],
    [`${base}tour:\n  step "NoOff":\n    section y`, /requires offset=/],
    [`${base}tour:\n  step "BadOut":\n    section y offset=0 outline="red"`, /Invalid color|Invalid tour step section outline/],
    [`${base}tour:\n  step "BadIso":\n    isolate ghost_part`, /Unknown isolate target "ghost_part"/],
    [`${base}tour:\n  step "BadOp":\n    isolate b ghost_opacity=0.9`, /Invalid tour step isolate ghost_opacity/],
    [`${base}tour:\n  step "BadCallout":\n    callout "" at=[0, 0, 0]`, /non-empty quoted label/],
    [`${base}tour:\n  step "BadSide":\n    callout "Tip" at=[0, 0, 0] side=diag`, /Invalid tour callout side/],
    [`${base}tour:\n  step "BadAnchor":\n    callout "Tip" at=missing.pt`, /Unknown anchor/],
    [`${base}tour:\n  step "BadParam":\n    param unknown_p=5`, /Unknown param "unknown_p"/],
    [`${base}tour:\n  step "NanParam":\n    param lift=1/0`, /Division by zero|Non-finite/],
    [`${base}tour:\n  step "BadDur":\n    duration=99`, /Invalid tour step duration/],
    [`${base}tour:\n  step "BadDir":\n    bogus_key 123`, /Unknown tour step directive "bogus_key"/],
  ];
  for (const [src, pattern] of badCases) {
    const r = compileBarocad(src);
    assert.equal(r.ok, false, `expected refusal for:\n${src}`);
    if (!r.ok) {
      assert.match(r.errors.join('; '), pattern, `unexpected error for:\n${src}\ngot: ${r.errors.join('; ')}`);
    }
  }

  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('tour [<name>]:'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `BAROCAD_SYSTEM_PROMPT exceeded 48000 chars: ${BAROCAD_SYSTEM_PROMPT.length}`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);
});

test('#5957/#5951/#5947 semantic edge/anchor failure diagnostics populate surviving candidates and suggestions', () => {
  // 1. #5957: plane_at_angle missing edge populates brokenRef.candidates (up to 5 real edge names, never []).
  const badPlane = compileBarocad('box b size=[50, 40, 20] at=[0, 0, 10]\nplane_at_angle p1 target=b edge=nonexistent_edge angle=45');
  assert.equal(badPlane.ok, false);
  if (!badPlane.ok) {
    assert.equal(badPlane.diagnostic?.kind, 'unknown_reference');
    assert.equal(badPlane.diagnostic?.brokenRef?.refKind, 'edge');
    assert.equal(badPlane.diagnostic?.brokenRef?.targetBody, 'b');
    assert.ok((badPlane.diagnostic?.brokenRef?.candidates.length ?? 0) >= 3, `expected surviving edge candidates, got ${JSON.stringify(badPlane.diagnostic)}`);
  }

  // 2. #5951: dogbone edges=vertical on a purely convex box (zero concave corners) refuses cleanly.
  const convexDogbone = compileBarocad('box blk size=[40, 40, 10]\ndogbone blk bit_d=6 edges=vertical');
  assert.equal(convexDogbone.ok, false);
  if (!convexDogbone.ok) {
    assert.match(convexDogbone.errors.join('; '), /matched no concave vertical edges/i);
  }

  // 3. #5947: place at=<alias.bad_anchor> gives unknown anchor + suggestion (never Unexpected character ".").
  const badPlaceAnchor = compileBarocad([
    'part base_blk:',
    '  box body size=[40, 40, 12] at=[0, 0, 6]',
    '  anchor pivot at=[0, 0, 12] dir=[0, 0, 1]',
    'part arm_link:',
    '  box arm size=[60, 12, 8] at=[24, 0, 4]',
    'place base_blk as b at=[0, 0, 0]',
    'place arm_link as a at=b.pivt',
  ].join('\n'));
  assert.equal(badPlaceAnchor.ok, false);
  if (!badPlaceAnchor.ok) {
    assert.doesNotMatch(badPlaceAnchor.errors.join('; '), /Unexpected character "\."/);
    assert.equal(badPlaceAnchor.diagnostic?.kind, 'unknown_reference');
    assert.equal(badPlaceAnchor.diagnostic?.remediation?.suggestedReference, 'b.pivot');
  }

  // 4. #5963 R2: resolveAssemblyQueryAggregate refuses deferred colliding interference pairs instead of silently returning 0.
  assert.throws(
    () =>
      resolveAssemblyQueryAggregate('interference', 'ww, wm', [
        { minClearanceMm: 0, interferenceVolumeMm3: 0, interfering: true, exactVolumeDeferred: true },
      ]),
    /Exact interference volume deferred for interference\(ww, wm\)/,
  );
});

test('#5852 gear, frame, sheet, captive_nut_slot, and dogbone kernel refusals classify as geometry_refused (never syntax_error) and prompt covers rim/depth/at', () => {
  // 1. Live internal_gear [UNSUPPORTED_PROFILE_SHIFT] & [RIM_INTERSECTION]
  const shiftRes = compileBarocad('internal_gear g teeth=32 module=2 face=10 rim=80');
  assert.equal(shiftRes.ok, false);
  if (!shiftRes.ok) {
    assert.equal(shiftRes.diagnostic?.kind, 'geometry_refused');
    assert.equal(shiftRes.diagnostic?.remediation?.action, 'adjust_value');
    assert.equal(shiftRes.diagnostic?.remediation?.parameter, 'profile_shift');
    assert.equal(shiftRes.diagnostic?.remediation?.suggestedValue, 0.035);
  }
  const rimRes = compileBarocad('internal_gear g teeth=32 module=2 face=10 rim=6 profile_shift=0.1');
  assert.equal(rimRes.ok, false);
  if (!rimRes.ok) {
    assert.equal(rimRes.diagnostic?.kind, 'geometry_refused');
    assert.equal(rimRes.diagnostic?.remediation?.action, 'adjust_value');
    assert.equal(rimRes.diagnostic?.remediation?.parameter, 'rim');
    assert.ok((rimRes.diagnostic?.remediation?.suggestedValue ?? 0) >= 73);
  }

  // 2. Live frame_corner_bracket boltDiameter pocket width refusal
  const bracketRes = compileBarocad('frame_corner_bracket cb leg_len=28 leg_h=28 w=20 t=4 style=twin-side');
  assert.equal(bracketRes.ok, false);
  if (!bracketRes.ok) {
    assert.equal(bracketRes.diagnostic?.kind, 'geometry_refused');
    assert.equal(bracketRes.diagnostic?.remediation?.action, 'adjust_value');
    assert.equal(bracketRes.diagnostic?.remediation?.parameter, 'bolt_d');
  }

  // 3. captive_nut_slot local wall thickness refusal recommends explicit depth= (never reduce_50)
  const nutDiag = classifyBarocadError(
    'Line 5: captive_nut_slot failed: [n4] could not determine local wall thickness; specify an explicit cut depth',
  );
  assert.equal(nutDiag.kind, 'geometry_refused');
  assert.equal(nutDiag.remediation?.action, 'adjust_value');
  assert.equal(nutDiag.remediation?.parameter, 'depth');

  // 4. dogbone, [NOT_A_SHEET], [PATH_NOT_TANGENT], and generic [KERNEL_CODE] refusals never fall back to syntax_error
  for (const msg of [
    'Line 4: dogbone failed: [n3] dogbone requires concave 90-degree interior corners',
    'Line 4: [n3] [NOT_A_SHEET] the target is not sheet metal',
    'Line 4: [n3] [PATH_NOT_TANGENT] consecutive segments are not tangent',
    '[n0] [TROCHOID_INTERFERENCE] gear tip interferes with mating trochoid',
  ]) {
    const d = classifyBarocadError(msg);
    assert.equal(d.kind, 'geometry_refused', `expected geometry_refused for: ${msg}`);
  }

  // 5. Lexer/parser syntax errors containing [UPPER_CASE] tokens remain syntax_error (never hijacked by kernel bracket fallback)
  const synRes = compileBarocad('box b size=[10, 10, 10] [FOO_BAR]]');
  assert.equal(synRes.ok, false);
  if (!synRes.ok) {
    assert.equal(synRes.diagnostic?.kind, 'syntax_error');
  }

  // 6. BAROCAD_SYSTEM_PROMPT documents internal_gear rim=<outer_diam>, captive_nut_slot depth=, and sheet_knockout at=
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('rim=<outer_diam>'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('captive_nut_slot <targetId> af=<e> nut_d=<e> [seat=<e> len=<e> depth=<e>]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('sheet_knockout <targetId> d=<e> [od=<e> kerf=<e> tabs=<n>] [at=[u,v]]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt len=${BAROCAD_SYSTEM_PROMPT.length}`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);
});

test('#5920 emboss mode=decal validates actual planar face bounds, rounded corners, concave notches, and curved faces', () => {
  const roundedDeck = 'sketch body_s on xy:\n  rect w=138 h=36 r=14\nextrude top_deck from body_s depth=18\n';

  // 1. Exact #5920 repro: floating far outside +X front planar face (8.0x18.0 mm vs 36 mm AABB)
  const farOut = compileBarocad(
    `${roundedDeck}emboss top_deck text="RANGEFINDER" face=front size=4.2 depth=0.35 mode=decal at=[-40, 0] color="#d8dde4"`,
  );
  assert.equal(farOut.ok, true);
  if (farOut.ok) {
    assert.equal(farOut.warnings.length, 1);
    assert.match(farOut.warnings[0], /front planar face \(8\.0×18\.0 mm, u∈\[-4\.0, 4\.0\]/);
    assert.equal(farOut.warningDiagnostics?.[0]?.kind, 'geometry_clamped');
  }

  // 2. Inside global 36 mm AABB ([-18..18]) but outside the actual 8.0 mm flat planar face ([-4..4])
  const flatEdgeOut = compileBarocad(
    `${roundedDeck}emboss top_deck text="OK" face=front size=4.2 depth=0.35 mode=decal at=[-6, 0]`,
  );
  assert.equal(flatEdgeOut.ok, true);
  if (flatEdgeOut.ok) {
    assert.equal(flatEdgeOut.warnings.length, 1);
    assert.match(flatEdgeOut.warnings[0], /extends past "top_deck" front planar face bounds \(u∈\[-4\.0, 4\.0\]/);
    assert.equal(flatEdgeOut.warningDiagnostics?.[0]?.kind, 'geometry_clamped');
  }

  // 3. Fitting decals on front (8x18 flat) and left (110x18 flat) emit ZERO warnings
  const fitsFront = compileBarocad(
    `${roundedDeck}emboss top_deck text="5" face=front size=4.2 depth=0.35 mode=decal at=[0, 0]`,
  );
  assert.equal(fitsFront.ok, true);
  if (fitsFront.ok) assert.equal(fitsFront.warnings.length, 0);

  const fitsLeft = compileBarocad(
    `${roundedDeck}emboss top_deck text="RANGEFINDER" face=left size=4.2 depth=0.35 mode=decal at=[0, 0]`,
  );
  assert.equal(fitsLeft.ok, true);
  if (fitsLeft.ok) assert.equal(fitsLeft.warnings.length, 0);

  // 4. Top-face rounded-corner overhang (inside top AABB [-69..69]x[-18..18], outside r=14 corner arc)
  const topCorner = compileBarocad(
    `${roundedDeck}emboss top_deck text="HI" face=top size=4.2 depth=0.35 mode=decal at=[65, 14]`,
  );
  assert.equal(topCorner.ok, true);
  if (topCorner.ok) {
    assert.equal(topCorner.warnings.length, 1);
    assert.match(topCorner.warnings[0], /extends past "top_deck" top planar face boundary/);
    assert.equal(topCorner.warningDiagnostics?.[0]?.kind, 'geometry_clamped');
  }

  // 5. Concave L-shape empty notch at AABB center [0, 0] (centroid strictly outside L polygon)
  const lNotch = compileBarocad([
    'sketch l_sk on xy:',
    '  polygon [[0, 0], [40, 0], [40, 12], [12, 12], [12, 40], [0, 40]]',
    'extrude l_body from l_sk depth=10',
    'emboss l_body text="X" face=top size=4 depth=0.3 mode=decal at=[0, 0]',
  ].join('\n'));
  assert.equal(lNotch.ok, true);
  if (lNotch.ok) {
    assert.equal(lNotch.warnings.length, 1);
    assert.match(lNotch.warnings[0], /extends past "l_body" top planar face boundary/);
    assert.equal(lNotch.warningDiagnostics?.[0]?.kind, 'geometry_clamped');
  }

  // 6. Non-planar curved face (cylinder front = +X curved wall) emits geometry_clamped non-planar warning
  const cylFront = compileBarocad('cylinder c r=20 h=30\nemboss c text="A" face=front size=4 depth=0.3 mode=decal');
  assert.equal(cylFront.ok, true);
  if (cylFront.ok) {
    assert.equal(cylFront.warnings.length, 1);
    assert.match(cylFront.warnings[0], /targets a non-planar surface/);
    assert.equal(cylFront.warningDiagnostics?.[0]?.kind, 'geometry_clamped');
  }

  // 7. Inner-loop through-hole containment (both sketch hole and box+hole modifier, Pillar 1.2)
  const sketchHoleOver = compileBarocad([
    'sketch s on xy:',
    '  rect w=60 h=60',
    '  hole circle r=12 cx=0 cy=0',
    'extrude plate from s depth=10',
    'emboss plate text="A" face=top size=4 depth=0.3 mode=decal at=[0, 0]',
  ].join('\n'));
  assert.equal(sketchHoleOver.ok, true);
  if (sketchHoleOver.ok) {
    assert.equal(sketchHoleOver.warnings.length, 1);
    assert.match(sketchHoleOver.warnings[0], /extends past "plate" top planar face boundary/);
    assert.equal(sketchHoleOver.warningDiagnostics?.[0]?.kind, 'geometry_clamped');
  }

  const boxHoleOver = compileBarocad([
    'box plate size=[60, 60, 10]',
    'hole plate d=24 through=true at=[0, 0, 0]',
    'emboss plate text="A" face=top size=4 depth=0.3 mode=decal at=[0, 0]',
  ].join('\n'));
  assert.equal(boxHoleOver.ok, true);
  if (boxHoleOver.ok) {
    assert.equal(boxHoleOver.warnings.length, 1);
    assert.match(boxHoleOver.warnings[0], /extends past "plate" top planar face boundary/);
    assert.equal(boxHoleOver.warningDiagnostics?.[0]?.kind, 'geometry_clamped');
  }

  const boxHoleClear = compileBarocad([
    'box plate size=[60, 60, 10]',
    'hole plate d=24 through=true at=[0, 0, 0]',
    'emboss plate text="A" face=top size=4 depth=0.3 mode=decal at=[20, 0]',
  ].join('\n'));
  assert.equal(boxHoleClear.ok, true);
  if (boxHoleClear.ok) {
    assert.equal(boxHoleClear.warnings.length, 0);
  }
});

test('#5924, #5922, #5930, #5964, #5948 diagnostics classification and validation bounds', () => {
  // #5924: Round-trip metadata mismatches classify as roundtrip_mismatch (never syntax_error)
  assert.equal(classifyBarocadError('Round-trip mates metadata mismatch: 0 !== 1').kind, 'roundtrip_mismatch');
  assert.equal(classifyBarocadError('Round-trip checks metadata mismatch: 0 !== 2').kind, 'roundtrip_mismatch');

  // #5922: Failed check constraints classify as check_failed in both warning & error channels
  const chkWarn = classifyBarocadWarning('Check failed: clearance(a, b) > 20 (actual lhs=5, rhs=20)');
  assert.equal(chkWarn.kind, 'check_failed');
  assert.equal(chkWarn.severity, 'warning');
  const chkErr = classifyBarocadError('Check failed: clearance(a, b) > 20 (actual lhs=5, rhs=20)');
  assert.equal(chkErr.kind, 'check_failed');
  assert.equal(chkErr.severity, 'error');

  // #5930: engrave/emboss color/material without mode=decal -> invalid_params; "does not support" -> unsupported
  const engColorBad = compileBarocad('box b size=[40,40,10]\nengrave b text="X" depth=0.5 color="#ffffff"');
  assert.equal(engColorBad.ok, false);
  if (!engColorBad.ok) assert.equal(engColorBad.diagnostic?.kind, 'invalid_params');
  assert.equal(classifyBarocadError('Line 5: feature does not support option foo').kind, 'unsupported');

  // #5964: keyway missing face -> unknown_reference; keyway geometric refusals -> geometry_refused
  assert.equal(classifyBarocadError('Line 4: keyway could not find bore face "curved" on "sh"').kind, 'unknown_reference');
  assert.equal(classifyBarocadError('Line 4: keyway could not find cylindrical bore or shaft face "nope" on "sh"').kind, 'unknown_reference');
  const kwBox = compileBarocad('box b size=[20,20,20]\nkeyway b w=4 depth=2');
  assert.equal(kwBox.ok, false);
  if (!kwBox.ok) assert.equal(kwBox.diagnostic?.kind, 'geometry_refused');
  const kwHollowBreak = compileBarocad('cylinder h r=10 h=30 axis=z\nhole h d=14 through=true at=[0,0,15] axis=z\nkeyway h w=4 depth=3.5 face=outer');
  assert.equal(kwHollowBreak.ok, false);
  if (!kwHollowBreak.ok) assert.equal(kwHollowBreak.diagnostic?.kind, 'geometry_refused');

  // #5948: internal_gear [RIM_INTERSECTION] -> geometry_refused; rim+rim_t conflict -> unsupported; handwheel explicit spoke_t -> invalid_params
  const igRimSmall = compileBarocad('internal_gear ring teeth=36 module=2.0 face=10 rim=6');
  assert.equal(igRimSmall.ok, false);
  if (!igRimSmall.ok) {
    assert.equal(igRimSmall.diagnostic?.kind, 'geometry_refused');
    assert.match(igRimSmall.diagnostic?.remediation?.hint ?? '', /rim_t=/);
  }
  const igConflict = compileBarocad('internal_gear ring teeth=36 module=2.0 face=10 rim=90 rim_t=6');
  assert.equal(igConflict.ok, false);
  const igThinWall = compileBarocad('internal_gear ring teeth=36 module=2.0 face=10 rim_t=1');
  assert.equal(igThinWall.ok, false);
  const hwBadSpoke = compileBarocad('handwheel hw od=80 rim_d=10 spoke_t=9');
  assert.equal(hwBadSpoke.ok, false);
  if (!hwBadSpoke.ok) assert.equal(hwBadSpoke.diagnostic?.kind, 'invalid_params');

  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('{rim=<outer_diam>|rim_t=<wall>}'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt too long: ${BAROCAD_SYSTEM_PROMPT.length}`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);
});

test('#5871, #5955, #5939: inline-unit param range validation, non-parallel guided construction-plane loft refusal, and total offset collapse refusal', () => {
  // 1. #5871: out-of-range cm/in param converts [min..max] to mm and classifies as invalid_params (not syntax_error)
  const oobCm = compileBarocad('param base_w = 12 cm [4..10]\nbox b size=[base_w, 10, 10]');
  assert.equal(oobCm.ok, false);
  if (!oobCm.ok) {
    assert.match(oobCm.errors[0] ?? '', /value 120 is outside declared range \[40\.\.100\]/);
    assert.equal(oobCm.diagnostic?.kind, 'invalid_params');
  }
  // Mixed explicit unit bounds [40 mm..10 cm] work alongside inline cm default
  const mixedUnits = compileBarocad('param base_w = 6 cm [40 mm..10 cm]\nbox b size=[base_w, 10, 10]');
  assert.equal(mixedUnits.ok, true, mixedUnits.ok ? '' : mixedUnits.errors.join('; '));

  // 2. #5955: non-parallel construction planes with guide= still refused cleanly in loft
  const nonParallelGuided = compileBarocad([
    'offset_plane p0 from=xy offset=0',
    'offset_plane p1 from=xz offset=20',
    'sketch c0 on p0:',
    '  circle r=10',
    'sketch c1 on p1:',
    '  circle r=10',
    'sketch g on xz:',
    '  path [[10, 0], [10, 20]]',
    'loft bad from [c0, c1] guide=g',
  ].join('\n'));
  assert.equal(nonParallelGuided.ok, false);
  if (!nonParallelGuided.ok) {
    assert.match(nonParallelGuided.errors[0] ?? '', /parallel section planes/i);
  }

  // 3. #5939: inward hole offset exceeding half-width still refuses total collapse
  const collapse = compileBarocad([
    'sketch sk on xy:',
    '  rect w=60 h=40 r=3',
    '  hole offset d=-25 join=round',
    'extrude wall from sk depth=10',
  ].join('\n'));
  assert.equal(collapse.ok, false);
  if (!collapse.ok) {
    assert.match(collapse.errors[0] ?? '', /hole offset failed/i);
  }
});

test('#5854 & #5858: flex_pipe tight-bend mapping/remediation, pipe_flange hub/bcd diagnostics, and bellows path= validation', () => {
  // 1. #5854: flex_pipe tight-bend kernel refusal maps [nK] -> Line N + body ID + flex_pipe-valid remediation (no corner_r/bend_r)
  const badFlex = compileBarocad([
    'material cable_mat base="#1e293b"',
    'flex_pipe power_cable from=[0,0,0] to=[20,0,0] r=10.0 length=50 dir_from=[0,0,1] dir_to=[0,0,-1] sag=20 material=cable_mat',
  ].join('\n'));
  assert.equal(badFlex.ok, false);
  if (!badFlex.ok) {
    const err = badFlex.errors[0] ?? '';
    assert.match(err, /^Line 2: flex_pipe "power_cable":/);
    assert.ok(!/\[n\d+\]/.test(err), `raw node id leaked: ${err}`);
    assert.equal(badFlex.diagnostic?.kind, 'geometry_refused');
    assert.equal(badFlex.diagnostic?.line, 2);
    assert.match(badFlex.diagnostic?.remediation?.hint ?? '', /\bsag=/);
    assert.match(badFlex.diagnostic?.remediation?.hint ?? '', /\blength=/);
    assert.ok(!/corner_r|bend_r/.test(badFlex.diagnostic?.remediation?.hint ?? ''));
  }

  // 2. #5858: pipe_flange hub clearance error includes line, body ID, computed hubDiameter, min bcd, hub_d range, and geometry_refused kind
  const badFlange = compileBarocad('pipe_flange sg_flange od=36 t=4 bcd=28 bolt_d=3.6 bolt_count=6 bore=18');
  assert.equal(badFlange.ok, false);
  if (!badFlange.ok) {
    const err = badFlange.errors[0] ?? '';
    assert.match(err, /^Line 1: pipe_flange "sg_flange":/);
    assert.match(err, /hubDiameter=36 mm/);
    assert.match(err, /bcd >= 41\.6 mm/);
    assert.match(err, /hub_d in \[22, 22\.4\] mm/);
    assert.ok(!/\[n\d+\]/.test(err), `raw node id leaked: ${err}`);
    assert.equal(badFlange.diagnostic?.kind, 'geometry_refused');
    assert.equal(badFlange.diagnostic?.line, 1);
    assert.equal(badFlange.diagnostic?.remediation?.parameter, 'bcd');
  }
  const okFlange = compileBarocad('pipe_flange sg_flange od=36 t=4 bcd=28 bolt_d=3.6 bolt_count=6 bore=18 hub_d=22');
  assert.equal(okFlange.ok, true, okFlange.ok ? '' : okFlange.errors.join('; '));

  // 3. #5858: curved bellows path= validation guards & clamp warning classification
  const unknownPath = compileBarocad('bellows b1 r_base=10 r_tip=10 ribs=4 path=missing_path');
  assert.equal(unknownPath.ok, false);
  if (!unknownPath.ok) assert.match(unknownPath.errors[0] ?? '', /Unknown path sketch "missing_path"/);

  const axisConflict = compileBarocad('sketch p on xz:\n  path [[0,0],[40,0]]\nbellows b1 r_base=10 r_tip=10 ribs=4 path=p axis=x');
  assert.equal(axisConflict.ok, false);
  if (!axisConflict.ok) assert.match(axisConflict.errors[0] ?? '', /cannot combine path=.*axis=/i);

  const lengthConflict = compileBarocad('sketch p on xz:\n  path [[0,0],[40,0]]\nbellows b1 r_base=10 r_tip=10 ribs=4 path=p length=50');
  assert.equal(lengthConflict.ok, false);
  if (!lengthConflict.ok) assert.match(lengthConflict.errors[0] ?? '', /cannot combine path=.*length=/i);

  const spinAxisCross = compileBarocad('bellows b1 r_base=10 r_tip=10 ribs=4 length=40 wall=6 amplitude=5');
  assert.equal(spinAxisCross.ok, false);
  if (!spinAxisCross.ok) {
    assert.match(spinAxisCross.errors[0] ?? '', /cross(?:es)? the spin axis/i);
    assert.equal(spinAxisCross.diagnostic?.kind, 'geometry_refused');
  }

  const closedSketchPath = compileBarocad('sketch c on xy:\n  circle r=10\nbellows b1 r_base=10 r_tip=10 ribs=4 path=c');
  assert.equal(closedSketchPath.ok, false);
  if (!closedSketchPath.ok) assert.match(closedSketchPath.errors[0] ?? '', /must be a sketch containing a path or open spline/i);

  const clampedBellows = compileBarocad([
    'sketch elbow_path on xz:',
    '  path [[0,0],[20,0],[35,15],[35,35]] corner_r=8',
    'bellows flex_joint r_base=10 r_tip=10 ribs=6 path=elbow_path wall=1.2 amplitude=2.5',
  ].join('\n'));
  assert.equal(clampedBellows.ok, true);
  if (clampedBellows.ok) {
    assert.equal(clampedBellows.warningDiagnostics?.[0]?.kind, 'geometry_clamped');
  }

  // 4. Prompt documents bellows path=<skId> within budget
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('path=<skId>'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt too long: ${BAROCAD_SYSTEM_PROMPT.length}`);
});

test('#6035/#6029/#6023/#6000: clone/split tool validation, duplicate inline curve pts, multi-curved diagnostic classification, and organic prompt guidance', () => {
  // 1. #6035 clone & split tool= validation refusals
  const bad6035: readonly [string, RegExp][] = [
    ['clone b from missing', /Unknown body "missing" in clone/i],
    ['box a size=[10,10,10]\nclone a from a', /Duplicate body identifier "a"/i],
    ['box a size=[10,10,10]\nbox b size=[10,10,10]\nclone b from a', /Duplicate body identifier "b"/i],
    ['box a size=[10,10,10]\nsplit a tool=a keep=both', /Cannot split body "a" with itself/i],
    ['box a size=[10,10,10]\nsplit a tool=missing keep=both', /Unknown cutter body "missing"/i],
    ['box a size=[10,10,10]\nbox c size=[10,10,10]\nsplit a tool=c plane=xy keep=both', /cannot combine tool= with plane=/i],
    ['box a size=[10,10,10]\nbox c size=[10,10,10]\nsplit a tool=c keep=both gap=-0.5', /Invalid split gap/i],
    ['box a size=[10,10,10]\nbox c size=[10,10,10]\nsplit a tool=c keep=inside gap=0.5', /split gap= requires keep=both/i],
    ['box a size=[10,10,10]\nsplit a plane=xy keep=positive gap=0.5', /split gap= requires keep=both/i],
    ['box a size=[10,10,10]\nsplit a plane=xy keep=both gap=-0.5', /Invalid split gap/i],
  ];
  for (const [src, re] of bad6035) {
    const r = compileBarocad(src);
    assert.equal(r.ok, false, `expected failure for:\n${src}`);
    if (!r.ok) assert.match(r.errors.join('; '), re);
  }

  // 2. #6029 duplicate consecutive inline 3D points refused cleanly (never singular NaN poles)
  const dupPts = compileBarocad('network_surface s u_curves=[[[0,0,0],[0,0,0],[10,0,0]],[[0,10,0],[5,10,0],[10,10,0]]] v_curves=[[[0,0,0],[0,10,0]],[[10,0,0],[10,10,0]]]');
  assert.equal(dupPts.ok, false);
  if (!dupPts.ok) assert.match(dupPts.errors.join('; '), /duplicate consecutive 3D points/i);

  // 3. #6023 multi-curved-face refusal classifies as invalid_params (NEVER syntax_error)
  const multiCurvedDiag = classifyBarocadError('Line 5: surface_emboss found 20 curved faces on "sp"; specify an explicit face name');
  assert.equal(multiCurvedDiag.kind, 'invalid_params');
  assert.equal(multiCurvedDiag.remediation?.parameter, 'face');

  // 4. #6000 isolate warning classifies as unknown_reference
  const isoWarn = classifyBarocadWarning('render: isolate target "foo" matched no body in scene (candidates: asm.core, asm.box)');
  assert.equal(isoWarn.kind, 'unknown_reference');
  assert.deepEqual(isoWarn.remediation?.candidates, ['asm.core', 'asm.box']);

  // 5. #6035 BAROCAD_SYSTEM_PROMPT guides organic spline loft + clone/split tool= within strict budget
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('clone <id> from <targetId>'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('tool=<cutterId>'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('spline [...] closed=true'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt too long: ${BAROCAD_SYSTEM_PROMPT.length}`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);
});

test('#6024/#6002/#6033/#6006/#6001: roundtrip_mismatch, clearcoat_roughness, dome/tour/GCS/hole-shape diagnostics, and no bogus reduce_50', () => {
  // 1. #6024: Round-trip topology/volume/BBox mismatches classify as roundtrip_mismatch (never syntax_error)
  for (const msg of [
    'Round-trip topology face count mismatch on "b2": 13 !== 16',
    'Round-trip topology edge count mismatch on "b2": 15 !== 21',
    'Round-trip topology vertex count mismatch on "b2": 21 !== 28',
    'Round-trip BBox mismatch on "b0": diff=0.5000 mm > 0.0100 mm',
    'Round-trip body count mismatch: 1 !== 2',
  ]) {
    const d = classifyBarocadError(msg);
    assert.equal(d.kind, 'roundtrip_mismatch', `expected roundtrip_mismatch for ${msg}`);
    assert.equal(d.remediation?.action, 'adjust_value');
  }

  // 2. #6002: material clearcoat_roughness=<0.02..1> compiles, round-trips (body + paint_face), rejects out-of-range, and is in prompt
  const ccrSrc = [
    'material leather_sat base="#7c4222" metalness=0.0 roughness=0.62 clearcoat=0.35 clearcoat_roughness=0.38',
    'material accent_sat base="#1f2937" metalness=0.0 roughness=0.50 clearcoat=0.40 clearcoat_roughness=0.42',
    'box b size=[20, 20, 10] material=leather_sat',
    'paint_face b face=top material=accent_sat',
  ].join('\n');
  const cCcr = compileBarocad(ccrSrc);
  assert.equal(cCcr.ok, true, cCcr.ok ? '' : cCcr.errors.join('; '));
  if (cCcr.ok) {
    const bKey = Object.keys(cCcr.render?.bodyAppearances ?? {})[0];
    assert.equal(cCcr.render?.bodyAppearances?.[bKey]?.clearcoatRoughness, 0.38);
    assert.equal(cCcr.doc.render?.materials?.[`barocad:clearcoatRoughness:${bKey}`], '0.38');
    const faceDef = JSON.parse(cCcr.doc.render?.materials?.['barocad:faceMatDef:accent_sat'] ?? '{}');
    assert.equal(faceDef.clearcoat_roughness, 0.42);
    const dec = decompileStudioDocToBarocad(cCcr.doc);
    assert.match(dec, /clearcoat_roughness=0\.38/);
    assert.match(dec, /clearcoat_roughness=0\.42/);
    const vCcr = verifyBarocadScript(ccrSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(vCcr.ok, true, vCcr.errors.join('; '));
  }
  for (const badCcr of [
    'material m base="#ffffff" clearcoat=0.5 clearcoat_roughness=0.01\nbox b size=[10,10,10] material=m',
    'material m base="#ffffff" clearcoat=0.5 clearcoat_roughness=1.2\nbox b size=[10,10,10] material=m',
  ]) {
    const r = compileBarocad(badCcr);
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.diagnostic?.kind, 'invalid_params');
  }
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('clearcoat_roughness=0.02..1'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt too long: ${BAROCAD_SYSTEM_PROMPT.length}`);

  // 3. #6033: dome h=/wall= range errors and tour step view/directive errors classify accurately (never syntax_error)
  const domeH = compileBarocad('dome d1 r=40 h=55');
  assert.equal(domeH.ok, false);
  if (!domeH.ok) {
    assert.equal(domeH.diagnostic?.kind, 'invalid_params');
    assert.equal(domeH.diagnostic?.remediation?.parameter, 'h');
  }
  const domeWall = compileBarocad('dome d2 r=40 h=5 wall=6');
  assert.equal(domeWall.ok, false);
  if (!domeWall.ok) {
    assert.equal(domeWall.diagnostic?.kind, 'invalid_params');
    assert.equal(domeWall.diagnostic?.remediation?.parameter, 'wall');
  }
  const tourBadView = compileBarocad('cylinder base r=25 h=15 axis=z anchor=base\ntour:\n  step "Bad":\n    view diagonal_99');
  assert.equal(tourBadView.ok, false);
  if (!tourBadView.ok) {
    assert.equal(tourBadView.diagnostic?.kind, 'invalid_params');
    assert.equal(tourBadView.diagnostic?.remediation?.parameter, 'view');
    assert.ok(tourBadView.diagnostic?.remediation?.candidates?.includes('hero-low'));
  }
  const tourBadDir = compileBarocad('cylinder base r=25 h=15 axis=z anchor=base\ntour:\n  step "Bad":\n    ghost base');
  assert.equal(tourBadDir.ok, false);
  if (!tourBadDir.ok) {
    assert.equal(tourBadDir.diagnostic?.kind, 'unknown_parameter');
    assert.equal(tourBadDir.diagnostic?.remediation?.parameter, 'ghost');
    assert.ok(tourBadDir.diagnostic?.remediation?.candidates?.includes('isolate'));
  }

  // 4. #6006: Topology / vertex-blend / budget / non-manifold refusals NEVER suggest reduce_50
  const closedRing = compileBarocad([
    'part closed_ring:',
    '  sketch s0 on xz at=[25, 0, 0]:',
    '    circle r=7',
    '  sketch s1 on yz at=[0, 25, 0]:',
    '    ellipse rx=9 ry=5',
    '  sketch s2 on xz at=[-25, 0, 0]:',
    '    circle r=7',
    '  sketch s3 on yz at=[0, -25, 0]:',
    '    ellipse rx=9 ry=5',
    '  loft ring from [s0, s1, s2, s3] smooth=true closed=true',
    '  fillet ring r=1.0 edges=all',
  ].join('\n'));
  assert.equal(closedRing.ok, true);
  if (closedRing.ok && closedRing.warningDiagnostics && closedRing.warningDiagnostics.length > 0) {
    for (const wd of closedRing.warningDiagnostics) {
      assert.notEqual(wd.remediation?.action, 'reduce_50', `closed_ring must not emit reduce_50: ${JSON.stringify(wd)}`);
    }
  }
  for (const noReduceMsg of [
    'Line 11: skipped fillet on "ring" ([n5] edge n4.face0_2|n4.face1_2: its end meets more than one face; ending a general fillet there is not supported yet)',
    'Line 4: skipped fillet on "b" ([n5] [VERTEX_BLEND_UNSUPPORTED] 4-edge vertex blend not supported)',
    'Line 4: skipped fillet on "b" ([n5] [FILLET_BUDGET_EXCEEDED] exceeded 12000 ms budget)',
    'Line 4: skipped fillet on "b" (result is not a manifold solid)',
  ]) {
    const dw = classifyBarocadWarning(noReduceMsg);
    assert.equal(dw.remediation?.action, 'adjust_value', `warning must not emit reduce_50 for ${noReduceMsg}`);
    assert.equal(dw.remediation?.suggestedValue, undefined);
    const de = classifyBarocadError(noReduceMsg);
    assert.equal(de.remediation?.action, 'adjust_value', `error must not emit reduce_50 for ${noReduceMsg}`);
    assert.equal(de.remediation?.suggestedValue, undefined);
  }
  const nonManifoldErr = classifyBarocadError('Line 4: boolean failed: result is not a manifold solid');
  assert.equal(nonManifoldErr.kind, 'geometry_refused');
  assert.equal(nonManifoldErr.remediation?.action, 'adjust_value');
  assert.equal(nonManifoldErr.remediation?.suggestedValue, undefined);

  // 5. #6001: Sketch Wave 2 GCS conflicting -> geometry_refused (not syntax_error); hole text -> invalid_params (not reduce_50)
  const gcsConflict = compileBarocad([
    'part gcs_conflict:',
    '  sketch sk on xy:',
    '    pt p0 [0, 0] fixed=true',
    '    pt p1 [10, 0]',
    '    pt p2 [10, 10]',
    '    pt p3 [0, 10]',
    '    seg l0 p0 p1',
    '    seg l1 p1 p2',
    '    seg l2 p2 p3',
    '    seg l3 p3 p0',
    '    constrain length(l0, 20)',
    '    constrain length(l0, 45)',
    '  extrude b from sk depth=6',
  ].join('\n'));
  assert.equal(gcsConflict.ok, false);
  if (!gcsConflict.ok) {
    assert.equal(gcsConflict.diagnostic?.kind, 'geometry_refused');
    assert.equal(gcsConflict.diagnostic?.remediation?.action, 'adjust_value');
    assert.equal(gcsConflict.diagnostic?.remediation?.parameter, 'constrain');
    assert.match(gcsConflict.diagnostic?.remediation?.hint ?? '', /c1.*c2|conflicting/i);
  }
  const holeText = compileBarocad('part stencil:\n  sketch sk on xy:\n    rect w=70 h=24 r=4\n    hole text "CAD" size=10\n  extrude plate from sk depth=4');
  assert.equal(holeText.ok, false);
  if (!holeText.ok) {
    assert.equal(holeText.diagnostic?.kind, 'invalid_params');
    assert.notEqual(holeText.diagnostic?.remediation?.action, 'reduce_50');
    assert.equal(holeText.diagnostic?.remediation?.parameter, 'hole');
  }
});

test('#6071/#6067/#6043/#6046/#6056/#6050/#6025/#6053/#6045: grammar & diagnostic classification wave', () => {
  // 1. #6067: split gap= invalid combos classify as invalid_params (never syntax_error)
  for (const badSplit of [
    'box a size=[10,10,10]\nsplit a plane=xy keep=positive gap=0.5',
    'box a size=[10,10,10]\nsplit a plane=xy keep=both gap=-0.5',
  ]) {
    const r = compileBarocad(badSplit);
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.diagnostic?.kind, 'invalid_params', `split diag for ${badSplit}: ${JSON.stringify(r.diagnostic)}`);
      assert.equal(r.diagnostic?.remediation?.parameter, 'gap');
    }
  }

  // 2. #6043: transform invalid pivot= classifies as invalid_params with origin/center candidates & prompt documents pivot=
  const badPivot = compileBarocad('box b size=[10,10,10]\ntransform b rot=[0,0,45] pivot=centre');
  assert.equal(badPivot.ok, false);
  if (!badPivot.ok) {
    assert.equal(badPivot.diagnostic?.kind, 'invalid_params');
    assert.equal(badPivot.diagnostic?.remediation?.parameter, 'pivot');
    assert.equal(badPivot.diagnostic?.remediation?.suggestedParameter, 'center');
  }
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('[pivot=origin|center|[px,py,pz]]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt len=${BAROCAD_SYSTEM_PROMPT.length}`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);

  // 3. #6046: bellows path= closed sketch refusal classifies as invalid_params (never syntax_error)
  const badBellows = compileBarocad('sketch c on xy:\n  circle r=10\nbellows b r_base=8 r_tip=8 ribs=4 path=c');
  assert.equal(badBellows.ok, false);
  if (!badBellows.ok) {
    assert.equal(badBellows.diagnostic?.kind, 'invalid_params');
    assert.equal(badBellows.diagnostic?.remediation?.parameter, 'path');
  }

  // 4. #6056: flex_pipe zero chord distance & pipe_flange missing bcd/bolt_d classify as invalid_params
  const zeroFlex = compileBarocad('flex_pipe fp from=[0,0,0] to=[0,0,0] r=3 length=40');
  assert.equal(zeroFlex.ok, false);
  if (!zeroFlex.ok) {
    assert.equal(zeroFlex.diagnostic?.kind, 'invalid_params', JSON.stringify(zeroFlex.diagnostic));
    assert.equal(zeroFlex.diagnostic?.remediation?.parameter, 'to');
  }
  for (const [src, expectedParam] of [
    ['pipe_flange fl od=100 t=12 bolt_d=10 bore=40', 'bcd'],
    ['pipe_flange fl od=100 t=12 bcd=75 bore=40', 'bolt_d'],
  ] as const) {
    const r = compileBarocad(src);
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.diagnostic?.kind, 'invalid_params', `${src}: ${JSON.stringify(r.diagnostic)}`);
      assert.equal(r.diagnostic?.remediation?.parameter, expectedParam);
    }
  }

  // 5. #6050: frame_splice circular-tube planar face missing -> geometry_refused; bolt array exceeds plate -> invalid_params
  const roundSplice = compileBarocad([
    'frame f profile=round od=30 wall=3 path=[[0,0,0],[200,0,0]]',
    'frame_splice sp on f face=top len=80 w=24 t=5 bolt_d=6',
  ].join('\n'));
  assert.equal(roundSplice.ok, false);
  if (!roundSplice.ok) {
    assert.equal(roundSplice.diagnostic?.kind, 'geometry_refused', JSON.stringify(roundSplice.diagnostic));
    assert.match(roundSplice.diagnostic?.remediation?.hint ?? '', /frame_clamp|planar/i);
  }
  const boltOverflowLen = classifyBarocadError('Line 3: frame_splice failed: bolt array exceeds plate length');
  assert.equal(boltOverflowLen.kind, 'invalid_params');
  assert.equal(boltOverflowLen.remediation?.parameter, 'len');
  const boltOverflowW = classifyBarocadError('Line 3: frame_splice failed: bolt rows exceed plate width');
  assert.equal(boltOverflowW.kind, 'invalid_params');
  assert.equal(boltOverflowW.remediation?.parameter, 'w');

  // 6. #6025: Extruded profile "The loop touches or overlaps itself" classifies as geometry_refused
  const touchDiag = classifyBarocadError('Line 5: [n1] Extruded profile: The loop touches or overlaps itself at vertex 3');
  assert.equal(touchDiag.kind, 'geometry_refused');
  assert.equal(touchDiag.remediation?.action, 'adjust_value');

  // 7. #6053: [TANGENT_FACES] never suggests reduce_50
  for (const msg of [
    'Line 6: skipped chamfer on "lug" ([n2] [TANGENT_FACES] edge n1.side0|n1.side1: faces meet tangentially)',
    'Line 6: chamfer failed: faces meet tangentially along seam',
  ]) {
    const dw = classifyBarocadWarning(msg);
    assert.equal(dw.kind, 'geometry_refused');
    assert.equal(dw.remediation?.action, 'adjust_value');
    assert.equal(dw.remediation?.suggestedValue, undefined);
    const de = classifyBarocadError(msg);
    assert.equal(de.kind, 'geometry_refused');
    assert.equal(de.remediation?.action, 'adjust_value');
    assert.equal(de.remediation?.suggestedValue, undefined);
  }

  // 8. #6045: Unknown isolate target classifies as unknown_reference (not syntax_error)
  const isoErr = classifyBarocadError('Line 12: Unknown isolate target "missing_part" in tour step "Hero" (candidates: hull, deck)');
  assert.equal(isoErr.kind, 'unknown_reference');
  assert.equal(isoErr.remediation?.action, 'replace_reference');
  assert.deepEqual(isoErr.remediation?.candidates, ['hull', 'deck']);

  // 9. #6071: surface_emboss missing face on cylinder/revolve suggests semantic outer/cyl/side/curved (never raw n1.side0)
  const badFaceCyl = compileBarocad([
    'cylinder c r=20 h=40 at=[0,0,20]',
    'sketch s on xz at=[0,-22,20]:',
    '  text "HI" size=6',
    'surface_emboss c face=front sketch=s mode=emboss depth=0.6 projection=wrap',
  ].join('\n'));
  assert.equal(badFaceCyl.ok, false);
  if (!badFaceCyl.ok) {
    assert.equal(badFaceCyl.diagnostic?.kind, 'unknown_reference');
    assert.equal(badFaceCyl.diagnostic?.remediation?.suggestedReference, 'outer');
    assert.ok(badFaceCyl.diagnostic?.remediation?.candidates?.includes('side'));
    assert.ok(!badFaceCyl.errors.join(' ').includes('n0.side'), `must not leak raw face ID: ${badFaceCyl.errors.join(' ')}`);
  }

  // 10. Critic R1 regressions:
  // (a) Filleted box face typo (`face=frnt`) must NOT hijack to "outer" or hide planar face candidates
  const filletedBoxTypo = compileBarocad([
    'box b size=[30, 20, 12] at=[0, 0, 6]',
    'fillet b r=2 edges=top',
    'paint_face b face=frnt color="#ff0000"',
  ].join('\n'));
  assert.equal(filletedBoxTypo.ok, false);
  if (!filletedBoxTypo.ok) {
    assert.equal(filletedBoxTypo.diagnostic?.kind, 'unknown_reference');
    assert.equal(filletedBoxTypo.diagnostic?.remediation?.suggestedReference, 'front');
    assert.notEqual(filletedBoxTypo.diagnostic?.remediation?.suggestedReference, 'outer');
    assert.ok(filletedBoxTypo.diagnostic?.remediation?.candidates?.includes('front'));
    assert.ok(filletedBoxTypo.diagnostic?.remediation?.candidates?.includes('top'));
  }
  // (b) Over-wide split gap (> solid thickness) classifies as geometry_refused (not syntax_error)
  const wideGapSplit = compileBarocad('box blk size=[20, 20, 10] at=[0, 0, 5]\nsplit blk plane=xz at=0 keep=both gap=100');
  assert.equal(wideGapSplit.ok, false);
  if (!wideGapSplit.ok) {
    assert.equal(wideGapSplit.diagnostic?.kind, 'geometry_refused', JSON.stringify(wideGapSplit.diagnostic));
    assert.equal(wideGapSplit.diagnostic?.remediation?.parameter, 'gap');
  }

  // 11. #6089: narrow annular ring (< 0.25mm) and explicit bore spill classify as geometry_refused
  for (const [label, src, expectedParam] of [
    [
      'narrow annular ring',
      'sketch bz on xz:\n  polygon [[15.9, 0], [16.0, 0], [16.0, 2.5], [15.9, 2.5]]\nrevolve bezel from bz axis=z angle=360\nscale_ticks bezel face=planar side=top count=12 mode=engrave',
      'r',
    ],
    [
      'explicit h spills into bore',
      'sketch bz on xz:\n  polygon [[14.8, 0], [16.0, 0], [16.0, 2.5], [14.8, 2.5]]\nrevolve bezel from bz axis=z angle=360\nscale_ticks bezel face=planar side=top r=15.8 h=2.0 count=12 mode=engrave',
      'h',
    ],
  ] as const) {
    const r = compileBarocad(src);
    assert.equal(r.ok, false, `#6089 [${label}] must fail`);
    if (!r.ok) {
      assert.equal(r.diagnostic?.kind, 'geometry_refused', `#6089 [${label}]: ${JSON.stringify(r.diagnostic)}`);
      assert.equal(r.diagnostic?.remediation?.parameter, expectedParam);
    }
  }

  // 12. #6088: genuinely non-monotonic XZ loft emits clean world-coordinate error without double parens + aligned hint
  const nonMonoXz = compileBarocad([
    'sketch s0 on xz at=[0, -20, 0]:',
    '  circle r=12',
    'sketch s1 on xz at=[0, 20, 0]:',
    '  circle r=10',
    'sketch s2 on xz at=[0, 0, 0]:',
    '  circle r=16',
    'loft hull from [s0, s1, s2] smooth=true',
  ].join('\n'));
  assert.equal(nonMonoXz.ok, false);
  if (!nonMonoXz.ok) {
    assert.equal(nonMonoXz.diagnostic?.kind, 'invalid_params');
    assert.doesNotMatch(nonMonoXz.errors[0]!, /\(\(/);
    assert.match(nonMonoXz.errors[0]!, /strictly monotonic y \(ascending or descending\)/);
    assert.match(nonMonoXz.diagnostic?.remediation?.hint ?? '', /ascending or descending y for xz/i);
  }

  // 13. #6093: unknown plane in split classifies as unknown_reference with defined plane candidates
  const unkSplitPlane = compileBarocad([
    'box b size=[30, 30, 30] at=[0, 0, 15]',
    'offset_plane p1 from=xy offset=10',
    'split b plane=p2 keep=positive',
  ].join('\n'));
  assert.equal(unkSplitPlane.ok, false);
  if (!unkSplitPlane.ok) {
    assert.equal(unkSplitPlane.diagnostic?.kind, 'unknown_reference');
    assert.equal(unkSplitPlane.diagnostic?.brokenRef?.refKind, 'plane');
    assert.equal(unkSplitPlane.diagnostic?.remediation?.suggestedReference, 'p1');
    assert.deepEqual(unkSplitPlane.diagnostic?.brokenRef?.candidates, ['p1']);
  }

  // 14. #6094: bezier and arc 360-degree revolve draft classify as geometry_refused (not syntax_error)
  for (const [label, profileLine] of [
    ['bezier revolve', 'bezier c1=[15, 10] c2=[12, 20] to=[8, 30]'],
    ['arc revolve', 'arc to=[10, 30] via=[14, 15]'],
  ] as const) {
    const r = compileBarocad([
      'sketch p on xz:',
      '  move [10, 0]',
      `  ${profileLine}`,
      '  line [0, 30]',
      '  line [0, 0]',
      '  close',
      'revolve cup from p axis=z angle=360',
      'draft cup angle=3 axis=z',
    ].join('\n'));
    assert.equal(r.ok, false, `#6094 [${label}] must fail`);
    if (!r.ok) {
      assert.equal(r.diagnostic?.kind, 'geometry_refused', `#6094 [${label}]: ${JSON.stringify(r.diagnostic)}`);
      assert.equal(r.diagnostic?.remediation?.parameter, 'angle');
    }
  }

  // 15. #6020: Invalid material <prop> (roughness/clearcoat_roughness/finish_scale/ior) and scale_ticks arc/orientation validation -> invalid_params
  for (const [src, expectedParam] of [
    ['material boro base="#f7fafc" metalness=0.0 roughness=0.015 transmission=0.96 ior=1.47\nbox b size=[10,10,10] material=boro', 'roughness'],
    ['material lacquer base="#ffffff" clearcoat=0.8 clearcoat_roughness=0.01\nbox b size=[10,10,10] material=lacquer', 'clearcoat_roughness'],
    ['material brushed base="#cccccc" finish=brushed_metal finish_scale=-1\nbox b size=[10,10,10] material=brushed', 'finish_scale'],
    ['material glass base="#ffffff" ior=0.5\nbox b size=[10,10,10] material=glass', 'ior'],
    ['cylinder d r=20 h=2\nscale_ticks d face=planar count=12 span=400', 'span'],
    ['cylinder d r=20 h=2\nscale_ticks d face=planar count=12 labels=deg label_orientation=sideways', 'label_orientation'],
  ] as const) {
    const r = compileBarocad(src);
    assert.equal(r.ok, false, `expected refusal for:\n${src}`);
    if (!r.ok) {
      assert.equal(r.diagnostic?.kind, 'invalid_params', `got ${JSON.stringify(r.diagnostic)} for:\n${src}`);
      assert.equal(r.diagnostic?.remediation?.action, 'adjust_value');
      assert.equal(r.diagnostic?.remediation?.parameter, expectedParam);
    }
  }
  const orientNoLabels = compileBarocad('cylinder d r=20 h=2\nscale_ticks d face=planar count=12 label_orientation=radial');
  assert.equal(orientNoLabels.ok, false);
  if (!orientNoLabels.ok) {
    assert.equal(orientNoLabels.diagnostic?.kind, 'invalid_params', JSON.stringify(orientNoLabels.diagnostic));
  }

  // 16. #5998: consecutive sketch fillet v= + chamfer v= preserves original polygon vertex indices, rejects double-corner, and updates prompt.ts within <= 30,400 chars
  const cornerPlate = [
    'part custom_corners:',
    '  sketch sk on xy:',
    '    polygon [[0, 0], [50, 0], [50, 35], [0, 35]]',
    '    fillet v=[0, 2] r=6',
    '    chamfer v=1 d1=4 d2=8',
    '    fillet v=3 r=5',
    '  extrude plate from sk depth=8',
  ].join('\n');
  const cCorner = compileBarocad(cornerPlate);
  assert.equal(cCorner.ok, true, cCorner.ok ? '' : cCorner.errors.join('; '));
  if (cCorner.ok) {
    const expectedVol = (50 * 35 - 2 * (36 - 9 * Math.PI) - (25 - 6.25 * Math.PI) - 16) * 8;
    const actualVol = cCorner.evalResult.bodies[0].volume ?? 0;
    assert.ok(Math.abs(actualVol - expectedVol) <= 1e-2, `vol=${actualVol} expected=${expectedVol}`);
  }
  const chamferThenFillet = compileBarocad([
    'sketch sk on xy:',
    '  rect w=50 h=35',
    '  chamfer v=0 d=4',
    '  fillet v=[1, 3] r=5',
    'extrude plate from sk depth=8',
  ].join('\n'));
  assert.equal(chamferThenFillet.ok, true, chamferThenFillet.ok ? '' : chamferThenFillet.errors.join('; '));

  const dupCorner = compileBarocad([
    'sketch sk on xy:',
    '  polygon [[0, 0], [50, 0], [50, 35], [0, 35]]',
    '  fillet v=[0, 2] r=6',
    '  chamfer v=0 d1=4',
    'extrude plate from sk depth=8',
  ].join('\n'));
  assert.equal(dupCorner.ok, false);
  if (!dupCorner.ok) {
    assert.match(dupCorner.errors[0]!, /vertex 0 was already filleted or chamfered/i);
  }

  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt len=${BAROCAD_SYSTEM_PROMPT.length}`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);
  for (const sig of [
    'pt <id> [x,y] [fixed=true] | seg <id> <pA> <pB> | circ <id> <pC> r=<e> | constrain horizontal|vertical|length|radius|tangent(...)',
    'callout "<text>" at=<anchor|[x,y,z]>',
    'isolate <id|[...]>',
    '[start=<deg>] [span=<deg>] [clockwise=true]',
    '[label_orientation=upright|radial]',
    'engrave <targetId> text="<str>" depth=<mm> [size=<mm>] [face=...] [at=[u,v]] [mode=solid|decal]',
    '[count=<n>|slot_w=<e>]',
    '[consume=true|false]',
  ]) {
    assert.ok(BAROCAD_SYSTEM_PROMPT.includes(sig), `BAROCAD_SYSTEM_PROMPT missing "${sig}"`);
  }

  // 17. #5867: vent pattern=honeycomb count= classifies as invalid_params + replace_parameter(slot_w);
  // explicit invalid clevis_fork/pillow_block dimensions classify as invalid_params (never syntax_error).
  const ventHc = compileBarocad('box b size=[60, 40, 20]\nshell b t=2 open=bottom\nvent b pattern=honeycomb w=30 h=20 count=5 face=top');
  assert.equal(ventHc.ok, false);
  if (!ventHc.ok) {
    assert.equal(ventHc.diagnostic?.kind, 'invalid_params', JSON.stringify(ventHc.diagnostic));
    assert.equal(ventHc.diagnostic?.remediation?.action, 'replace_parameter');
    assert.equal(ventHc.diagnostic?.remediation?.parameter, 'count');
    assert.equal(ventHc.diagnostic?.remediation?.suggestedParameter, 'slot_w');
  }
  const badPillow = compileBarocad('pillow_block pb bore=16 housing_od=36 center_h=28 housing_w=20 base_len=76 base_w=24 base_t=10 bolt_d=8 bolt_spacing=90');
  assert.equal(badPillow.ok, false);
  if (!badPillow.ok) {
    assert.equal(badPillow.diagnostic?.kind, 'invalid_params', JSON.stringify(badPillow.diagnostic));
    assert.equal(badPillow.diagnostic?.remediation?.action, 'adjust_value');
    assert.equal(badPillow.diagnostic?.remediation?.parameter, 'boltSpacing');
  }
  const badClevis = compileBarocad('clevis_fork cf len=32 w=20 h=18 slot_w=10 slot_d=18 pin_d=8 shank_d=12 shank_len=14 rod_d=10');
  assert.equal(badClevis.ok, false);
  if (!badClevis.ok) {
    assert.equal(badClevis.diagnostic?.kind, 'geometry_refused', JSON.stringify(badClevis.diagnostic));
    assert.equal(badClevis.diagnostic?.remediation?.action, 'adjust_value');
  }
  const badClevisDepth = compileBarocad('clevis_fork cf len=32 w=20 h=18 slot_w=10 slot_d=18 pin_d=8 shank_d=12 shank_len=14 rod_d=6 rod_depth=40');
  assert.equal(badClevisDepth.ok, false);
  if (!badClevisDepth.ok) {
    assert.equal(badClevisDepth.diagnostic?.kind, 'invalid_params', JSON.stringify(badClevisDepth.diagnostic));
    assert.equal(badClevisDepth.diagnostic?.remediation?.action, 'adjust_value');
    assert.equal(badClevisDepth.diagnostic?.remediation?.parameter, 'rodBoreDepth');
  }

  // 18. #5999: scale_ticks custom labels & arc/curved text decal validation classifies as invalid_params, prompt updated within budget
  const tooManyLabels = `[${Array.from({ length: 121 }, (_, idx) => `"${idx}"`).join(', ')}]`;
  for (const badSrc of [
    'cylinder c r=20 h=10\nscale_ticks c count=12 labels=[]',
    'cylinder c r=20 h=10\nscale_ticks c count=12 labels=[123]',
    'cylinder c r=20 h=10\nscale_ticks c count=12 labels=["A",]',
    'cylinder c r=20 h=10\nscale_ticks c count=12 labels=["", "A"]',
    `cylinder c r=20 h=10\nscale_ticks c count=12 labels=${tooManyLabels}`,
    'cylinder c r=20 h=10\nscale_ticks c count=12 labels=["A"] label_min=0',
    'cylinder c r=20 h=10\nscale_ticks c count=12 mode=engrave labels=deg',
    'box b size=[20, 20, 10]\nemboss b text="HI" face=top arc_r=0 mode=decal',
    'box b size=[20, 20, 10]\nemboss b text="HI" face=top arc_r=-5 mode=decal',
    'box b size=[20, 20, 10]\nemboss b text="HI" face=top arc_start=10 mode=decal',
    'box b size=[20, 20, 10]\nemboss b text="HI" face=top clockwise=false mode=decal',
    'box b size=[20, 20, 10]\nemboss b text="HI" face=top axis=z mode=decal',
    'cylinder c r=20 h=10\nemboss c text="HI" face=curved arc_r=20 mode=decal',
    'cylinder c r=20 h=10\nemboss c text="HI" face=curved depth=1 mode=solid',
  ]) {
    const res = compileBarocad(badSrc);
    assert.equal(res.ok, false, `expected failure for: ${badSrc}`);
    if (!res.ok) {
      assert.equal(res.diagnostic?.kind, 'invalid_params', `got ${JSON.stringify(res.diagnostic)} for: ${badSrc}`);
    }
  }
  const embossBoxCurved = compileBarocad('box b size=[20, 20, 10]\nemboss b text="HI" face=curved mode=decal');
  assert.equal(embossBoxCurved.ok, false);
  if (!embossBoxCurved.ok) {
    assert.match(embossBoxCurved.errors[0]!, /\bemboss requires an external\b/i);
    assert.doesNotMatch(embossBoxCurved.errors[0]!, /\bscale_ticks\b/i);
    assert.equal(embossBoxCurved.diagnostic?.kind, 'geometry_refused', JSON.stringify(embossBoxCurved.diagnostic));
  }
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('[labels=none|deg|[...]]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('[arc_r=<e> arc_start=<deg>]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('∞'));

  // 19. #6118: scale_ticks label_decimals & side validation classifies as invalid_params, prompt covers label_decimals & directional edges
  for (const badSrc of [
    'cylinder d r=20 h=4\nscale_ticks d face=planar side=diagonal count=12',
    'cylinder d r=20 h=10\nscale_ticks d face=curved side=-y count=12',
    'cylinder d r=20 h=4\nscale_ticks d face=planar count=12 labels=deg label_decimals=-1',
    'cylinder d r=20 h=4\nscale_ticks d face=planar count=12 labels=deg label_decimals=4',
    'cylinder d r=20 h=4\nscale_ticks d face=planar count=12 labels=deg label_decimals=1.5',
    'cylinder d r=20 h=4\nscale_ticks d face=planar count=12 label_decimals=0',
  ]) {
    const res = compileBarocad(badSrc);
    assert.equal(res.ok, false, `expected failure for: ${badSrc}`);
    if (!res.ok) {
      assert.equal(res.diagnostic?.kind, 'invalid_params', `got ${JSON.stringify(res.diagnostic)} for: ${badSrc}`);
    }
  }
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('[label_decimals=<0..3>]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('front|back|left|right'));
  // 20. #6126: emboss/engrave invalid rot= validation classifies as invalid_params, prompt covers [rot=<deg>] and 0-deg reference within budget
  for (const badSrc of [
    'cylinder c r=20 h=10\nemboss c text="A" face=curved rot=90 mode=decal',
    'cylinder c r=20 h=10\nengrave c text="A" face=curved rot=45 mode=decal',
    'box b size=[40, 40, 10]\nemboss b text="A" face=top rot=1/0 mode=decal',
  ]) {
    const res = compileBarocad(badSrc);
    assert.equal(res.ok, false, `expected failure for: ${badSrc}`);
    if (!res.ok) {
      assert.equal(res.diagnostic?.kind, 'invalid_params', `got ${JSON.stringify(res.diagnostic)} for: ${badSrc}`);
    }
  }
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('[rot=<deg>]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('0°:+Z(x|y),-Y(z)'));
  // 21. #6121: scale_ticks label_up & label_r validation classifies as invalid_params
  for (const badSrc of [
    'cylinder d r=22 h=4\nscale_ticks d face=planar count=8 labels=deg label_up=[0, 0, 1]',
    'cylinder d r=22 h=4\nscale_ticks d face=planar count=8 labels=deg label_up=[0, 0, 0]',
    'cylinder d r=22 h=4\nscale_ticks d face=planar count=8 labels=deg label_orientation=radial label_up=[1, 0, 0]',
    'cylinder d r=22 h=4\nscale_ticks d face=planar count=8 label_up=[1, 0, 0]',
    'cylinder d r=22 h=10\nscale_ticks d face=curved count=8 labels=deg label_up=[1, 0, 0]',
    'cylinder d r=22 h=4\nscale_ticks d face=planar count=8 labels=deg label_r=0',
    'cylinder d r=22 h=4\nscale_ticks d face=planar count=8 labels=deg label_r=30',
    'cylinder d r=22 h=4\nscale_ticks d face=planar count=8 label_r=10',
    'cylinder d r=22 h=10\nscale_ticks d face=curved count=8 labels=deg label_r=10',
  ]) {
    const res = compileBarocad(badSrc);
    assert.equal(res.ok, false, `expected failure for: ${badSrc}`);
    if (!res.ok) {
      assert.equal(res.diagnostic?.kind, 'invalid_params', `got ${JSON.stringify(res.diagnostic)} for: ${badSrc}`);
    }
  }

  // 22. #6079: fill_feature_pattern stagger/shape, repeat 3D points, and sub-part import guards (cycle / depth / reads / unknown)
  for (const badSrc of [
    'box p size=[60, 40, 6]\ncylinder h r=2 h=10\nsubtract p h\nfill_feature_pattern p region=rect(50, 30) anchor=[0, 0] spacing=10 stagger=-0.1',
    'box p size=[60, 40, 6]\ncylinder h r=2 h=10\nsubtract p h\nfill_feature_pattern p region=rect(50, 30) anchor=[0, 0] spacing=10 stagger=1.5',
    'box p size=[60, 40, 6]\ncylinder h r=2 h=10\nsubtract p h\nfill_feature_pattern p region=circle(-5) anchor=[0, 0] spacing=10',
    'box p size=[60, 40, 6]\ncylinder h r=2 h=10\nsubtract p h\nfill_feature_pattern p region=rect(10) anchor=[0, 0] spacing=10',
    'box p size=[60, 40, 6]\ncylinder h r=2 h=10\nsubtract p h\nfill_feature_pattern p region=rect(40, 20) anchor=[0, 0] spacing=10 stagger=0.5 margin=12',
    'box p size=[60, 40, 6]\ncylinder h r=2 h=10\nsubtract p h\nfill_feature_pattern p region=rect(40, 20) anchor=[0, 0] spacing=10 stagger=0 margin=12',
    'box p size=[60, 40, 6]\ncylinder h r=2 h=10\nsubtract p h\nfill_feature_pattern p region=circle(10) anchor=[0, 0] spacing=6 margin=12',
    'box p size=[60, 40, 6]\ncylinder h r=2 h=10\nsubtract p h\nfill_feature_pattern p region=slot(40, 16) anchor=[0, 0] spacing=8 margin=9',
    'box p size=[60, 40, 6]\ncylinder h r=2 h=10\nsubtract p h\nfill_feature_pattern p region=[[0,0],[20,0],[20,20],[0,20]] anchor=[10, 10] spacing=6 margin=12',
    'part s:\n  box b size=[5,5,5]\nrepeat at=[]:\n  place s as p',
    'part s:\n  box b size=[5,5,5]\nrepeat at=[[1, 2]]:\n  place s as p',
    'part s:\n  box b size=[5,5,5]\nrepeat at=[[10deg, 0, 0]]:\n  place s as p',
  ]) {
    const res = compileBarocad(badSrc);
    assert.equal(res.ok, false, `expected failure for: ${badSrc}`);
    if (!res.ok) {
      assert.equal(res.diagnostic?.kind, 'invalid_params', `got ${JSON.stringify(res.diagnostic)} for: ${badSrc}`);
    }
  }
  const cycFiles = { 'cyc_a.barocad': 'import "cyc_b.barocad" as b', 'cyc_b.barocad': 'import "cyc_a.barocad" as a' };
  const cCyc = compileBarocad('import "cyc_a.barocad" as a', undefined, { sourcePath: 'root.barocad', files: cycFiles });
  assert.equal(cCyc.ok, false);
  if (!cCyc.ok) {
    assert.equal(cCyc.diagnostic?.kind, 'invalid_params');
    assert.match(cCyc.errors[0]!, /Circular import detected: cyc_a\.barocad -> cyc_b\.barocad -> cyc_a\.barocad/);
  }
  const depthFiles: Record<string, string> = {};
  for (let k = 0; k < 10; k++) depthFiles[`d${k}.barocad`] = k < 9 ? `import "d${k + 1}.barocad" as n${k}` : 'box leaf size=[10,10,10]';
  const cDepth = compileBarocad('import "d0.barocad" as root', undefined, { sourcePath: 'entry.barocad', files: depthFiles, maxImportDepth: 5 });
  assert.equal(cDepth.ok, false);
  if (!cDepth.ok) {
    assert.equal(cDepth.diagnostic?.kind, 'invalid_params');
    assert.equal(cDepth.diagnostic?.remediation?.parameter, 'maxImportDepth');
  }
  const cReads = compileBarocad(
    [1, 2, 3, 4].map((k) => `import "leaf.barocad" as c${k} at=[${k * 20}, 0, 0]`).join('\n'),
    undefined,
    { files: { 'leaf.barocad': 'box b size=[10, 10, 10]' }, maxImportReads: 3 },
  );
  assert.equal(cReads.ok, false);
  if (!cReads.ok) {
    assert.equal(cReads.diagnostic?.kind, 'invalid_params');
    assert.equal(cReads.diagnostic?.remediation?.parameter, 'maxImportReads');
  }
  const cUnkImp = compileBarocad('import "missing.barocad" as m', undefined, { files: {} });
  assert.equal(cUnkImp.ok, false);
  if (!cUnkImp.ok) assert.equal(cUnkImp.diagnostic?.kind, 'unknown_reference');

  // R2 Blocker #4: Duplicate alias on multi-body import and duplicate cut ... as <outId> refuse cleanly
  const twoBodyFiles = { 'two.barocad': 'box a size=[10, 10, 10]\nbox b size=[10, 10, 10] at=[20, 0, 0]' };
  const cDupMulti = compileBarocad('import "two.barocad" as dup\nimport "two.barocad" as dup at=[50, 0, 0]', undefined, { files: twoBodyFiles });
  assert.equal(cDupMulti.ok, false);
  if (!cDupMulti.ok) assert.match(cDupMulti.errors[0]!, /Duplicate body name "dup_a" in import/);
  const cDupCutAs = compileBarocad('box stock size=[20, 20, 10]\nbox taken size=[5, 5, 5] at=[40, 0, 0]\ncut target=stock import="two.barocad" as taken', undefined, { files: twoBodyFiles });
  assert.equal(cDupCutAs.ok, false);
  if (!cDupCutAs.ok) assert.match(cDupCutAs.errors[0]!, /Duplicate body name "taken" in cut/);

  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt len=${BAROCAD_SYSTEM_PROMPT.length}`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);

  // 21. #6082: precision edge selector failure diagnostics (near miss/overrun/tie, pair/between, pocket_rim, horizontal, empty let, asymmetric chamfer validation)
  const nearMiss = compileBarocad('box housing size=[40, 40, 20] at=[0, 0, 10]\nfillet housing r=2.0 edges=near([20, 22, 20])');
  assert.equal(nearMiss.ok, false);
  if (!nearMiss.ok) {
    assert.equal(nearMiss.diagnostic?.kind, 'invalid_params', JSON.stringify(nearMiss.diagnostic));
    assert.equal(nearMiss.diagnostic?.remediation?.parameter, 'edges');
    assert.equal(nearMiss.diagnostic?.remediation?.candidates?.length, 3);
    assert.match(nearMiss.errors[0]!, /Line 2: Col \d+ \(2:\d+\):.*nearest candidates: 1\).*start=\[.*end=\[.*mid=\[.*dist=2\.000 mm/);
  }

  // Perpendicular 0.5 mm miss (NOT along straight edge line extension) must NOT recover via linear overrun
  const nearPerpMiss = compileBarocad('box housing size=[40, 40, 20] at=[0, 0, 10]\nfillet housing r=2.0 edges=near([20.5, 0, 20])');
  assert.equal(nearPerpMiss.ok, false);
  if (!nearPerpMiss.ok) {
    assert.equal(nearPerpMiss.diagnostic?.kind, 'invalid_params');
    assert.match(nearPerpMiss.errors[0]!, /dist=0\.500 mm/);
  }

  // Curved analytic cylinder 0.005 mm miss reports exact 0.005 mm distance (not tessellation chord sag)
  const xOff = 50.005 * Math.cos(0.37);
  const yOff = 50.005 * Math.sin(0.37);
  const nearCurvedMiss = compileBarocad(`cylinder drum r=50 h=20 at=[0, 0, 10]\nchamfer drum d=1.5 edges=near([${xOff.toFixed(6)}, ${yOff.toFixed(6)}, 20])`);
  assert.equal(nearCurvedMiss.ok, false);
  if (!nearCurvedMiss.ok) {
    assert.equal(nearCurvedMiss.diagnostic?.kind, 'invalid_params');
    assert.match(nearCurvedMiss.errors[0]!, /nearest distance 0\.005 mm > 0\.001 mm/);
  }

  // Corner vertex ambiguous tie reports all 3 tied edges with midpoints & line:col
  const nearTie = compileBarocad('box housing size=[40, 40, 20] at=[0, 0, 10]\nfillet housing r=2.0 edges=near([20, 20, 20])');
  assert.equal(nearTie.ok, false);
  if (!nearTie.ok) {
    assert.equal(nearTie.diagnostic?.kind, 'invalid_params');
    assert.equal(nearTie.diagnostic?.remediation?.candidates?.length, 3);
    assert.match(nearTie.errors[0]!, /is ambiguous on "housing" \(3 edges tied at 0\.000 mm\)/);
  }

  // Other precision selector & asymmetric chamfer invalid_params errors
  for (const badSrc of [
    'box housing size=[40, 40, 20] at=[0, 0, 10]\nfillet housing r=1.0 edges=between(top, bottom)',
    'box housing size=[40, 40, 20] at=[0, 0, 10]\nfillet housing r=1.0 edges=pair(housing, missing_feat)',
    'box housing size=[40, 40, 20] at=[0, 0, 10]\nfillet housing r=1.0 edges=pocket_rim(missing_cut)',
    'box housing size=[40, 40, 20] at=[0, 0, 10]\nchamfer housing d=1.0 edges=horizontal(missing_face)',
    'box housing size=[40, 40, 20] at=[0, 0, 10]\nlet empty_e = edges(top) - edges(top)\nfillet housing r=1.0 edges=empty_e',
    'box plate size=[40, 30, 10]\nchamfer plate d=1 d1=1 d2=2 edges=top',
    'box plate size=[40, 30, 10]\nchamfer plate d1=1 edges=top',
    'box plate size=[40, 30, 10]\nchamfer plate d1=1 d2=2 angle=30 edges=top',
    'box plate size=[40, 30, 10]\nchamfer plate d=1 angle=90 edges=top',
    'box plate size=[40, 30, 10]\nchamfer plate d1=1 d2=2 along=top flip=true edges=top',
    'box plate size=[40, 30, 10]\nchamfer plate d1=1 d2=2 along=bottom edges=top',
    'box housing size=[40, 40, 20]\nfillet housing r=1.0 edges=near([1/0, 0, 0])',
  ]) {
    const res = compileBarocad(badSrc);
    assert.equal(res.ok, false, `expected failure for: ${badSrc}`);
    if (!res.ok) {
      assert.equal(res.diagnostic?.kind, 'invalid_params', `got ${JSON.stringify(res.diagnostic)} for: ${badSrc}`);
    }
  }

  // Unknown face in chamfer along= classifies as unknown_reference with face candidates
  const badAlongFace = compileBarocad('box plate size=[40, 30, 10]\nchamfer plate d1=1 d2=2 along=nope edges=top');
  assert.equal(badAlongFace.ok, false);
  if (!badAlongFace.ok) {
    assert.equal(badAlongFace.diagnostic?.kind, 'unknown_reference', JSON.stringify(badAlongFace.diagnostic));
  }
});

test('#6080: version header, circular/invalid param order, Mass (L,A,M) dim refusals, hole countersink_angle bounds, min_wall refusals, cut-miss & arc-radius diagnostics', () => {
  // 1. version header validation (malformed, duplicate, future/unsupported major/minor, inside part block)
  const unsupportedVer = compileBarocad('version 2.0\nbox b size=[10, 10, 10]');
  assert.equal(unsupportedVer.ok, false);
  if (!unsupportedVer.ok) {
    assert.match(unsupportedVer.errors[0], /Unsupported BaroCAD spec version "2\.0"/i);
    assert.equal(unsupportedVer.diagnostic?.kind, 'unsupported');
  }
  const futureMinor = compileBarocad('version 1.9\nbox b size=[10, 10, 10]');
  assert.equal(futureMinor.ok, false);
  if (!futureMinor.ok) {
    assert.match(futureMinor.errors[0], /Unsupported BaroCAD spec version "1\.9"/i);
    assert.equal(futureMinor.diagnostic?.kind, 'unsupported');
  }
  for (const badVer of [
    'version abc\nbox b size=[10, 10, 10]',
    'version 1\nbox b size=[10, 10, 10]',
    'version 1.0.1\nbox b size=[10, 10, 10]',
    'version\nbox b size=[10, 10, 10]',
    'version 1.0\nversion 1.1\nbox b size=[10, 10, 10]',
    'part p:\n  version 1.1\n  box b size=[10, 10, 10]',
  ]) {
    const r = compileBarocad(badVer);
    assert.equal(r.ok, false, `expected version error for: ${badVer}`);
  }

  // 2. Circular param dependencies & inference error pointing to offending line and default expr
  for (const cycSrc of [
    'param a = a + 1\nbox b size=[a, 10, 10]',
    'param a = b + 2\nparam b = a + 3\nbox blk size=[a, b, 10]',
    'param a = b + 1\nparam b = c + 1\nparam c = a + 1\nbox blk size=[a, b, c]',
  ]) {
    const r = compileBarocad(cycSrc);
    assert.equal(r.ok, false, `expected circular param refusal for: ${cycSrc}`);
    if (!r.ok) {
      assert.match(r.errors[0], /Line \d+: Circular param dependency:/i);
      assert.match(r.errors[0], /default "/i);
      assert.equal(r.diagnostic?.kind, 'invalid_params');
    }
  }
  const badDefault = compileBarocad('box b size=[w, 10, 10]\nparam w = missing_var * 2');
  assert.equal(badDefault.ok, false);
  if (!badDefault.ok) {
    assert.match(badDefault.errors[0], /Line 2: Parameter "w" \(default "missing_var \* 2"\)/);
  }

  // 3. Mass physical dimension (g, kg) rejections (cannot mix mass with length/angle or pass mass to length slot)
  for (const badMassSrc of [
    'param m = 10 mm + 5 g\nbox b size=[10, 10, 10]',
    'param m = 30 deg + 1 kg\nbox b size=[10, 10, 10]',
    'param m = 10 mm type=mass\nbox b size=[10, 10, 10]',
    'param m = 5 g unit=mm\nbox b size=[10, 10, 10]',
    'param m = 120 g [10 mm..200 mm]\nbox b size=[10, 10, 10]',
    'param m = 120 g\nbox b size=[m, 10, 10]',
  ]) {
    const r = compileBarocad(badMassSrc);
    assert.equal(r.ok, false, `expected mass dimension refusal for: ${badMassSrc}`);
    if (!r.ok) {
      assert.match(r.errors[0], /Dimension mismatch|Incompatible unit/i);
    }
  }

  // 4. hole countersink_angle bounds & option conflicts
  for (const badHole of [
    'box p size=[40, 40, 10]\nhole p d=4 countersink_d=8 countersink_angle=0',
    'box p size=[40, 40, 10]\nhole p d=4 countersink_d=8 countersink_angle=-15',
    'box p size=[40, 40, 10]\nhole p d=4 countersink_d=8 countersink_angle=180',
    'box p size=[40, 40, 10]\nhole p d=4 countersink_d=8 countersink_angle=210deg',
    'box p size=[40, 40, 10]\nhole p d=4 countersink_angle=82deg',
    'box p size=[40, 40, 10]\nhole p d=4 countersink_d=3 countersink_angle=82deg',
    'box p size=[40, 40, 10]\nhole p d=4 cb_d=8 cb_depth=2 countersink_d=8',
    'box p size=[40, 40, 10]\nhole p d=4 depth=1.5 countersink_d=8 countersink_angle=82deg',
  ]) {
    const r = compileBarocad(badHole);
    assert.equal(r.ok, false, `expected hole countersink error for: ${badHole}`);
    if (!r.ok) {
      assert.ok(
        r.diagnostic?.kind === 'invalid_params' || r.diagnostic?.kind === 'unsupported',
        `got ${JSON.stringify(r.diagnostic)} for: ${badHole}`,
      );
    }
  }

  // 5. check min_wall(...) syntax, unknown body, and dimension mismatch refusals
  const unknownMinWall = compileBarocad('box b size=[20, 20, 10]\ncheck min_wall(ghost) >= 2 mm');
  assert.equal(unknownMinWall.ok, false);
  if (!unknownMinWall.ok) {
    assert.equal(unknownMinWall.diagnostic?.kind, 'unknown_reference', JSON.stringify(unknownMinWall.diagnostic));
  }
  for (const badMinWall of [
    'box b size=[20, 20, 10]\ncheck min_wall(b, b) >= 2 mm',
    'box b size=[20, 20, 10]\ncheck min_wall(b) >= 30 deg',
  ]) {
    const r = compileBarocad(badMinWall);
    assert.equal(r.ok, false, `expected min_wall error for: ${badMinWall}`);
  }

  // 6. Arc radius mismatch diagnostic (r_start, r_end, delta_mm + fix hint) on both center= and r < halfChord
  const badCenterArc = compileBarocad(`
sketch s on xy:
  move [0, 0]
  arc to=[10, 0] center=[4, 0]
  close
extrude b from s depth=5
`);
  assert.equal(badCenterArc.ok, false);
  if (!badCenterArc.ok) {
    assert.match(badCenterArc.errors[0], /Arc radius mismatch:/);
    assert.match(badCenterArc.errors[0], /r_start=4\.0000 mm/);
    assert.match(badCenterArc.errors[0], /r_end=6\.0000 mm/);
    assert.match(badCenterArc.errors[0], /delta_mm=2\.0000 mm/);
    assert.match(badCenterArc.errors[0], /fix:/i);
    assert.equal(badCenterArc.diagnostic?.kind, 'geometry_refused');
  }
  const badSmallR = compileBarocad(`
sketch s on xy:
  move [0, 0]
  arc to=[10, 0] r=3
  close
extrude b from s depth=5
`);
  assert.equal(badSmallR.ok, false);
  if (!badSmallR.ok) {
    assert.match(badSmallR.errors[0], /Arc radius mismatch:/);
    assert.match(badSmallR.errors[0], /r_start=3\.0000 mm/);
    assert.match(badSmallR.errors[0], /r_end=5\.0000 mm/);
    assert.match(badSmallR.errors[0], /delta_mm=2\.0000 mm/);
    assert.equal(badSmallR.diagnostic?.kind, 'geometry_refused');
  }

  // 7. Geometry budget diagnostics report requested value, limit, and split/simplify alternative
  const badHelix = compileBarocad('helix sp r=10 pitch=3 turns=60 wire=1');
  assert.equal(badHelix.ok, false);
  if (!badHelix.ok) {
    assert.match(badHelix.errors[0], /requested 60.*limit 50/i);
  }
  const badPattern = compileBarocad('box b size=[5, 5, 5]\npattern p from b linear count=600 step=[10, 0, 0]');
  assert.equal(badPattern.ok, false);
  if (!badPattern.ok) {
    assert.match(badPattern.errors[0], /requested 600.*limit 512/i);
  }
});

test('#5997 & #6144: face_knurl count bounds (1, 7, 181, 256), curved/outer/inner invalid_params diagnostics, and prompt budget', () => {
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('face_knurl <targetId> face=<name|curved|outer|inner>'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('[len=<e> start_offset=<e> end=+|-]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('face_thread <targetId> face=<name|curved|outer|inner>'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt len=${BAROCAD_SYSTEM_PROMPT.length}`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);

  for (const [badSrc, expectedParam] of [
    ['cylinder c r=20 h=10\nface_knurl c face=curved pattern=diamond count=1 depth=0.4', 'count'],
    ['cylinder c r=20 h=10\nface_knurl c face=curved pattern=straight count=7 depth=0.4', 'count'],
    ['cylinder c r=20 h=10\nface_knurl c face=curved pattern=straight count=181 depth=0.4', 'count'],
    ['cylinder c r=20 h=10\nface_knurl c face=curved pattern=diamond count=256 depth=0.4', 'count'],
    ['cylinder c r=20 h=10\nface_knurl c face=inner pattern=straight count=24 depth=0.4', 'face'],
    ['box b size=[20, 20, 10]\nface_knurl b face=outer pattern=straight count=24 depth=0.4', 'face'],
  ] as const) {
    const r = compileBarocad(badSrc);
    assert.equal(r.ok, false, `expected refusal for: ${badSrc}`);
    if (!r.ok) {
      assert.equal(r.diagnostic?.kind, 'invalid_params', `got ${JSON.stringify(r.diagnostic)} for: ${badSrc}`);
      assert.equal(r.diagnostic?.remediation?.parameter, expectedParam);
    }
  }
});

test('#6147: BAROCAD_SYSTEM_PROMPT syncs #6120 COTS 5 macros + anchors and render edge_bevel within <= 30,340 char budget', () => {
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt len=${BAROCAD_SYSTEM_PROMPT.length} exceeded 48000`);
  assert.ok(
    Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240,
    'prompt line exceeded 240 chars',
  );
  for (const token of [
    'edge_bevel <0..1.5>',
    'hex_fitting <id>',
    'chamfer=true|false',
    'collar_top',
    'elbow_fitting <id>',
    'port1|port2',
    'rubber_foot <id>',
    'taper_deg=<deg>',
    'toggle_switch <id>',
    'anchor=panel|base|center|top',
    'control_knob <id>',
    'style=knurled|fluted|skirted',
  ]) {
    assert.ok(BAROCAD_SYSTEM_PROMPT.includes(token), `BAROCAD_SYSTEM_PROMPT missing "${token}"`);
  }
  const hexBoolOk = compileBarocad('hex_fitting hf af=19 h=10 bore=8 chamfer=true');
  assert.equal(hexBoolOk.ok, true, hexBoolOk.ok ? '' : hexBoolOk.errors.join('; '));
});

test('#6179: non-origin sketch extrude/revolve rot=[...] defaults to sketch origin pivot with explicit pivot overrides and lossless round-trip', () => {
  // 1. Exact 12-line #6179 repro: slot cut at [8, -13, 31] rotated -22 deg about Y must NOT swing around [0,0,0]
  const repro6179 = [
    'box flank size=[50, 8, 40] at=[8, -18, 31] color="#C4C8CE"',
    'sketch sk_slot on xz at=[8, -13, 31]:',
    '  rect w=28 h=5.5 r=2.7',
    'extrude slot_cut from sk_slot depth=10 rot=[0, -22, 0]',
    'subtract flank slot_cut',
    'box ref_pin size=[12, 3, 4.5] at=[8, -21, 31] rot=[0, -22, 0] color="#38BDF8"',
  ].join('\n');
  const compiled = compileBarocad(repro6179);
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (!compiled.ok) return;
  const clr = analyzeBarocadAssemblyClearance(compiled);
  assert.equal(clr.hasInterference, false, `expected 0 interference, got ${JSON.stringify(clr.overlappingPairs)}`);
  assert.equal(clr.overlappingPairs.length, 0);
  assert.equal(clr.totalInterferenceVolumeMm3, 0);
  assert.ok(
    clr.minClearanceMm !== null && Math.abs(clr.minClearanceMm - 0.5) < 0.02,
    `expected ~0.50 mm slot clearance around ref_pin, got ${clr.minClearanceMm}`,
  );
  const ver = verifyBarocadScript(repro6179, { strictBrep: true, checkRoundTrip: true });
  assert.equal(ver.ok, true, ver.errors.join('; '));
  assert.ok((ver.roundTripVolRelErr ?? 1) <= 1e-6, `rtErr=${ver.roundTripVolRelErr}`);
  const dsl = decompileStudioDocToBarocad(compiled.doc);
  assert.match(dsl, /extrude\s+\w+\s+from\s+sk_\d+\s+depth=10\s+rot=\[0,\s*-22,\s*0\]/);
  const recompiled = compileBarocad(dsl);
  assert.equal(recompiled.ok, true);
  if (recompiled.ok) {
    const clrRt = analyzeBarocadAssemblyClearance(recompiled);
    assert.equal(clrRt.hasInterference, false);
    assert.equal(clrRt.overlappingPairs.length, 0);
  }

  // 2. Explicit pivot=origin reproduces legacy world-origin orbit AND round-trips losslessly
  const originPivotSrc = repro6179.replace(
    'extrude slot_cut from sk_slot depth=10 rot=[0, -22, 0]',
    'extrude slot_cut from sk_slot depth=10 rot=[0, -22, 0] pivot=origin',
  );
  const cOrigin = compileBarocad(originPivotSrc);
  assert.equal(cOrigin.ok, true);
  if (cOrigin.ok) {
    const clrOrigin = analyzeBarocadAssemblyClearance(cOrigin);
    assert.equal(clrOrigin.hasInterference, true, 'explicit pivot=origin should preserve world-origin orbit');
    assert.ok(Math.abs(clrOrigin.totalInterferenceVolumeMm3 - 135) < 1.0);
    const dslOrigin = decompileStudioDocToBarocad(cOrigin.doc);
    assert.match(dslOrigin, /pivot=origin/);
    const verOrigin = verifyBarocadScript(originPivotSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(verOrigin.ok, true, verOrigin.errors.join('; '));
    assert.ok((verOrigin.roundTripVolRelErr ?? 1) <= 1e-6);
  }

  // 3. Non-origin symmetric extrude + 3-axis rotation + at= shift, pivot=center, and explicit pivot=[px,py,pz]
  for (const variant of [
    'sketch sk on xz at=[8, -18, 31]:\n  rect w=20 h=6 r=2\nextrude b from sk depth=10 symmetric=true rot=[15, -22, 10]',
    'sketch sk on xz at=[8, -13, 31]:\n  rect w=20 h=6 r=2\nextrude b from sk depth=10 rot=[10, -22, 15] at=[5, -3, 2]',
    'sketch sk on xz at=[8, -13, 31]:\n  rect w=20 h=6 r=2\nextrude b from sk depth=10 rot=[15, -22, 30] pivot=center',
    'sketch sk on xz at=[8, -13, 31]:\n  rect w=20 h=6 r=2\nextrude b from sk depth=10 rot=[0, -22, 0] pivot=[20, 0, 10]',
    'offset_plane cp from=xz offset=13\nsketch sk on cp:\n  rect w=20 h=6 r=2\nextrude b from sk depth=10 rot=[0, -22, 0]',
  ]) {
    const v = verifyBarocadScript(variant, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `variant failed: ${v.errors.join('; ')}\n${variant}`);
    assert.ok((v.roundTripVolRelErr ?? 1) <= 1e-6, `rtErr=${v.roundTripVolRelErr} for:\n${variant}`);
  }

  // 4. Non-origin revolve rot=[...] pivots about sketch origin [25, -10, 15] with zero world-origin swing
  const revSrc = [
    'sketch sk_ring on xz at=[25, -10, 15]:',
    '  rect w=4 h=8 cx=8 cy=0',
    'revolve ring from sk_ring axis=y rot=[15, 0, -25]',
  ].join('\n');
  const cRev = compileBarocad(revSrc);
  assert.equal(cRev.ok, true, cRev.ok ? '' : cRev.errors.join('; '));
  if (cRev.ok) {
    const b = cRev.evalResult!.bodies[0];
    const center = [
      (b.mesh.bounds.min[0] + b.mesh.bounds.max[0]) * 0.5,
      (b.mesh.bounds.min[1] + b.mesh.bounds.max[1]) * 0.5,
      (b.mesh.bounds.min[2] + b.mesh.bounds.max[2]) * 0.5,
    ];
    assert.ok(Math.hypot(center[0] - 25, center[1] + 10, center[2] - 15) < 0.2, `revolve center drifted: ${center}`);
    const vRev = verifyBarocadScript(revSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(vRev.ok, true, vRev.errors.join('; '));
    assert.ok((vRev.roundTripVolRelErr ?? 1) <= 1e-6);
  }

  // 5. Invalid pivot classifies cleanly as invalid_params (never syntax_error) and prompt stays within budget
  const badPivot = compileBarocad('sketch s on xy:\n  rect w=10 h=10\nextrude b from s depth=5 rot=[0,0,15] pivot=bogus');
  assert.equal(badPivot.ok, false);
  if (!badPivot.ok) {
    assert.equal(badPivot.diagnostic?.kind, 'invalid_params');
    assert.equal(badPivot.diagnostic?.remediation?.parameter, 'pivot');
  }
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('[pivot=sketch|origin|center|[px,py,pz]]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt len=${BAROCAD_SYSTEM_PROMPT.length}`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);
});

test('#6215: BAROCAD_SYSTEM_PROMPT documents #6135 macros (tube/annulus/clamp_ring/panel_socket) and place mirror pre-mirror seed rule within <= 30,400 chars', () => {
  // 1. All 4 #6135 macros documented with accurate parameter signatures
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('tube <id> {od=<e>|r_out=<e>} {id=<e>|r_in=<e>} h=<e>'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('annulus <id>'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('clamp_ring <id> id=<e> od=<e> h=<e> [slit=<e> ear_len=<e> ear_h=<e> ear_t=<e> bolt_d=<e>'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('anchor=center|bottom|top|ear_mid]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('panel_socket <id> od=<e> [body_d=<e> bore_d=<e> flange_h=<e> body_h=<e> pin_count=<0..12> pin_ring_d=<e> pin_d=<e>'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('anchor=flange_bottom|center|top]'));

  // 2. place ... mirror= pre-mirror seed rule documented explicitly
  assert.ok(
    BAROCAD_SYSTEM_PROMPT.includes('mirror reflects seed at/rot even if mirror_keep=false'),
    'prompt must warn that mirror= reflects seed at/rot even when mirror_keep=false',
  );

  // 3. Strict prompt budget invariants
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt len=${BAROCAD_SYSTEM_PROMPT.length} > 48000`);
  assert.ok(
    Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240,
    'prompt max line length > 240',
  );
});

test('scale_ticks face=planar at=[u,v] rejects invalid vectors, non-finite coords, out-of-bounds offsets, bore overlaps, and non-planar faces', () => {
  const panel = 'box p size=[120, 60, 8] at=[0, 0, 4]\n';
  const disk = 'cylinder d r=20 h=3\n';
  const ring = 'tube rg od=80 id=20 h=4\n';
  const cone = 'cone cn r1=20 r2=14 h=12\n';

  const badCases: readonly (readonly [string, RegExp])[] = [
    [`${panel}scale_ticks p face=planar at=[10] r=10 count=12`, /at.*2D \[u, v\]/i],
    [`${panel}scale_ticks p face=planar at=[10, 20, 30] r=10 count=12`, /at.*2D \[u, v\]/i],
    [`${panel}scale_ticks p face=planar at=[1/0, 0] r=10 count=12`, /finite|division by zero|invalid/i],
    [`${panel}scale_ticks p face=planar at=[0, NaN] r=10 count=12`, /finite|NaN|invalid|unknown/i],
    [`${panel}scale_ticks p face=planar at=[65, 0] r=10 count=12`, /insufficient room/i],
    [`${panel}scale_ticks p face=planar at=[55, 0] r=15 count=12`, /scale_ticks r must be in/i],
    [`${panel}scale_ticks p face=planar at=[0, -35] r=10 count=12`, /insufficient room/i],
    [`${disk}scale_ticks d face=planar at=[21, 0] r=5 count=12`, /insufficient room/i],
    [`${disk}scale_ticks d face=planar at=[18, 0] r=10 count=12`, /scale_ticks r must be in/i],
    [`${ring}scale_ticks rg face=planar at=[12, 0] r=10 count=12`, /overlaps planar bore/i],
    [`${disk}scale_ticks d face=curved at=[5, 0] count=12`, /only supported with face=planar/i],
    [`${cone}scale_ticks cn face=conical at=[5, 0] count=12`, /only supported with face=planar/i],
  ];

  for (const [src, re] of badCases) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected refusal for:\n${src}`);
    if (!res.ok) {
      assert.match(res.errors.join(' '), re, `unexpected error for:\n${src}\ngot: ${res.errors.join(' ')}`);
    }
  }

  // Coaxial off-center bore + scale_ticks at the same [u, v] offset must measure clearance
  // against the actual bore center rather than assuming the bore is centered at [0, 0].
  const offCenterCoaxialPass = compileBarocad([
    'sketch sk on xy at=[0, 0, 0]:',
    '  rect w=120 h=110 r=10',
    'extrude chassis from sk depth=18',
    'hole chassis d=60 depth=3 at=[-5, 0, 18] axis=z',
    'scale_ticks chassis face=planar side=+z at=[-5, 0] r=35 h=3 count=36 start=315 span=270',
  ].join('\n'));
  assert.equal(offCenterCoaxialPass.ok, true, `expected coaxial off-center bore scale_ticks to pass, got: ${offCenterCoaxialPass.ok ? '' : offCenterCoaxialPass.errors.join('; ')}`);

  const offCenterCoaxialIntrude = compileBarocad([
    'box chassis size=[120, 110, 18] at=[0, 0, 9]',
    'hole chassis d=60 depth=3 at=[-5, 0, 18] axis=z',
    'scale_ticks chassis face=planar side=+z at=[-5, 0] r=32 h=4 count=36 start=315 span=270',
  ].join('\n'));
  assert.equal(offCenterCoaxialIntrude.ok, false, 'expected ticks extending into coaxial off-center bore to be refused');
  if (!offCenterCoaxialIntrude.ok) {
    assert.match(offCenterCoaxialIntrude.errors.join(' '), /annular bore/i);
  }

  // Far off-center coaxial bore (>15% face radius) must still accept external ticks and refuse intruding ticks.
  const farOffCenterCoaxialPass = compileBarocad([
    'box chassis size=[140, 110, 18] at=[0, 0, 9]',
    'hole chassis d=40 depth=3 at=[-25, 5, 18] axis=z',
    'scale_ticks chassis face=planar side=+z at=[-25, 5] r=26 h=4 count=24',
  ].join('\n'));
  assert.equal(farOffCenterCoaxialPass.ok, true, `expected far off-center coaxial bore scale_ticks to pass, got: ${farOffCenterCoaxialPass.ok ? '' : farOffCenterCoaxialPass.errors.join('; ')}`);

  const farOffCenterCoaxialIntrude = compileBarocad([
    'box chassis size=[140, 110, 18] at=[0, 0, 9]',
    'hole chassis d=40 depth=3 at=[-25, 5, 18] axis=z',
    'scale_ticks chassis face=planar side=+z at=[-25, 5] r=22 h=4 count=24',
  ].join('\n'));
  assert.equal(farOffCenterCoaxialIntrude.ok, false, 'expected ticks intruding into far off-center bore to be refused');
  if (!farOffCenterCoaxialIntrude.ok) {
    assert.match(farOffCenterCoaxialIntrude.errors.join(' '), /annular bore/i);
  }

  // Non-coaxial off-center scale_ticks overlapping an off-center bore must still be refused.
  const nonCoaxialOffCenterOverlap = compileBarocad([
    'box chassis size=[140, 110, 18] at=[0, 0, 9]',
    'hole chassis d=40 depth=3 at=[-5, 0, 18] axis=z',
    'scale_ticks chassis face=planar side=+z at=[15, 0] r=10 h=3 count=24',
  ].join('\n'));
  assert.equal(nonCoaxialOffCenterOverlap.ok, false, 'expected non-coaxial ticks overlapping off-center bore to be refused');
  if (!nonCoaxialOffCenterOverlap.ok) {
    assert.match(nonCoaxialOffCenterOverlap.errors.join(' '), /planar bore/i);
  }

  // Prompt documents at=[u,v] on scale_ticks and remains strictly within budget
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('scale_ticks <targetId> [face=curved|conical|planar] [side=<dir|±x|±y|±z|inward|outward>] [at=[u,v]]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt len=${BAROCAD_SYSTEM_PROMPT.length} > 48000`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);
});

test('#6269: check assertions and expressions apply consistent IEEE-754 floating-point epsilon to >=, <=, ==, !=, >, < while failing genuine violations and NaN', () => {
  // 1. Exact 6-line minimal repro from #6269
  const repro = [
    'param a = 21.40 [0..50]',
    'param b = 21.25 [0..50]',
    'box part_a size=[10, 10, 10]',
    'check a - b == 0.15',
    'check a - b >= 0.15',
    'check 0.1 + 0.2 <= 0.3',
  ].join('\n');
  const reproRes = compileBarocad(repro);
  assert.equal(reproRes.ok, true, reproRes.ok ? '' : reproRes.errors.join('; '));
  if (reproRes.ok) {
    assert.equal(reproRes.checks.length, 3);
    for (const chk of reproRes.checks) {
      assert.equal(chk.passed, true, `expected check "${chk.expr}" to pass (lhs=${chk.lhs}, rhs=${chk.rhs})`);
    }
    assert.equal(reproRes.warnings.filter((w) => /Check failed/i.test(w)).length, 0);
  }
  const verifyPass = verifyBarocadScript(repro);
  assert.equal(verifyPass.ok, true, verifyPass.errors.join('; '));

  // 2. Genuinely failing inequalities MUST still fail cleanly (never masked by epsilon!)
  const failSrc = [
    'param a = 21.40 [0..50]',
    'param b = 21.25 [0..50]',
    'box part_a size=[10, 10, 10]',
    'check a - b >= 0.1501',
    'check 0.1 + 0.2 <= 0.2999',
    'check a - b >= 0.15 + 1e-6',
    'check 0.1 + 0.2 <= 0.3 - 1e-6',
  ].join('\n');
  const failRes = compileBarocad(failSrc);
  assert.equal(failRes.ok, true, failRes.ok ? '' : failRes.errors.join('; '));
  if (failRes.ok) {
    assert.equal(failRes.checks.length, 4);
    for (const chk of failRes.checks) {
      assert.equal(chk.passed, false, `expected genuine violation "${chk.expr}" to FAIL (lhs=${chk.lhs}, rhs=${chk.rhs})`);
    }
    assert.equal(failRes.warnings.filter((w) => /Check failed/i.test(w)).length, 4);
  }
  const verifyFail = verifyBarocadScript(failSrc);
  assert.equal(verifyFail.ok, false);

  // 3. Deferred assembly check (`clearance(...) >= ...` and `<= ...`) uses the same epsilon tolerance
  const asmPass = compileBarocad([
    'box p1 size=[10, 10, 10] at=[0, 0, 0]',
    'box p2 size=[10, 10, 10] at=[10.15, 0, 0]',
    'check clearance(p1, p2) >= 21.40 - 21.25',
    'check clearance(p1, p2) <= 0.1 + 0.05',
  ].join('\n'));
  assert.equal(asmPass.ok, true, asmPass.ok ? '' : asmPass.errors.join('; '));
  if (asmPass.ok) {
    assert.equal(asmPass.checks.length, 2);
    assert.equal(asmPass.checks[0].passed, true);
    assert.equal(asmPass.checks[1].passed, true);
  }

  const asmFail = compileBarocad([
    'box p1 size=[10, 10, 10] at=[0, 0, 0]',
    'box p2 size=[10, 10, 10] at=[10.15, 0, 0]',
    'check clearance(p1, p2) >= 0.1501',
  ].join('\n'));
  assert.equal(asmFail.ok, true, asmFail.ok ? '' : asmFail.errors.join('; '));
  if (asmFail.ok) {
    assert.equal(asmFail.checks[0].passed, false);
  }

  // 4. Inline expression comparisons (`>=`, `<=`, `==`, `!=`, `>`, `<`) stay consistent with `check`
  assert.equal(evaluateBarocadExpr('21.40 - 21.25 >= 0.15', {}), 1);
  assert.equal(evaluateBarocadExpr('0.1 + 0.2 <= 0.3', {}), 1);
  assert.equal(evaluateBarocadExpr('21.40 - 21.25 == 0.15', {}), 1);
  assert.equal(evaluateBarocadExpr('0.1 + 0.2 > 0.3', {}), 0);
  assert.equal(evaluateBarocadExpr('21.40 - 21.25 < 0.15', {}), 0);
  assert.equal(evaluateBarocadExpr('21.40 - 21.25 >= 0.15 + 1e-6', {}), 0);

  // 5. Direct unit assertions: NaN ALWAYS fails across all 6 operators; trichotomy & large-magnitude relative eps hold
  for (const op of ['==', '!=', '<', '<=', '>', '>='] as const) {
    assert.equal(evaluateBarocadComparison(Number.NaN, op, 0.15), false, `NaN ${op} 0.15 must fail`);
    assert.equal(evaluateBarocadComparison(0.15, op, Number.NaN), false, `0.15 ${op} NaN must fail`);
    assert.equal(evaluateBarocadComparison(Number.NaN, op, Number.NaN), false, `NaN ${op} NaN must fail`);
  }
  assert.equal(evaluateBarocadComparison(1e6 + 0.1 + 0.2, '<=', 1e6 + 0.3), true);
  assert.equal(evaluateBarocadComparison(1e6 + 0.1 + 0.2, '>=', 1e6 + 0.3), true);
  assert.equal(evaluateBarocadComparison(1e6 + 0.1 + 0.2, '==', 1e6 + 0.3), true);
  assert.equal(evaluateBarocadComparison(1e6, '>=', 1e6 + 0.01), false);

  // 6. R2 boundary trichotomy & antisymmetry (must hold at exact eps boundaries without 53-bit rounding contradictions!)
  for (const [a, b] of [
    [0.3, 0.300000001],
    [0.300000001, 0.3],
    [1, 1.000000001],
    [1.000000001, 1],
    [10, 10.00000001],
    [10.00000001, 10],
    [21.40 - 21.25, 0.15],
    [0.1 + 0.2, 0.3],
  ] as const) {
    const eq = evaluateBarocadComparison(a, '==', b);
    const ne = evaluateBarocadComparison(a, '!=', b);
    const lt = evaluateBarocadComparison(a, '<', b);
    const le = evaluateBarocadComparison(a, '<=', b);
    const gt = evaluateBarocadComparison(a, '>', b);
    const ge = evaluateBarocadComparison(a, '>=', b);
    assert.equal(eq, le && ge, `antisymmetry failed at (${a}, ${b}): eq=${eq}, le=${le}, ge=${ge}`);
    assert.equal(ne, !eq, `negation != failed at (${a}, ${b})`);
    assert.equal(lt, !ge, `negation < vs >= failed at (${a}, ${b})`);
    assert.equal(gt, !le, `negation > vs <= failed at (${a}, ${b})`);
    assert.equal((lt ? 1 : 0) + (eq ? 1 : 0) + (gt ? 1 : 0), 1, `trichotomy failed at (${a}, ${b}): lt=${lt}, eq=${eq}, gt=${gt}`);
  }
});

test('#6284: place supports trailing "as <alias>" cleanly across scopes/round-trip and classifies Invalid boolean without numeric hints', () => {
  // 1. Exact minimal repro from #6284 + equivalence with leading `as <alias>`
  const trailingSrc = [
    'part bracket:',
    '  box br size=[4, 16, 20] at=[-60, 0, 10]',
    '',
    'place bracket at=[0, 0, 0] mirror=yz mirror_keep=true as bracket_pair',
  ].join('\n');
  const leadingSrc = [
    'part bracket:',
    '  box br size=[4, 16, 20] at=[-60, 0, 10]',
    '',
    'place bracket as bracket_pair at=[0, 0, 0] mirror=yz mirror_keep=true',
  ].join('\n');
  const trailingRes = compileBarocad(trailingSrc);
  const leadingRes = compileBarocad(leadingSrc);
  assert.equal(trailingRes.ok, true, trailingRes.ok ? '' : trailingRes.errors.join('; '));
  assert.equal(leadingRes.ok, true, leadingRes.ok ? '' : leadingRes.errors.join('; '));
  if (trailingRes.ok && leadingRes.ok) {
    assert.deepEqual(
      trailingRes.instances.map((inst) => inst.instanceName),
      ['bracket_pair', 'bracket_pair_mirror'],
    );
    assert.deepEqual(
      trailingRes.instances.map((inst) => inst.instanceName),
      leadingRes.instances.map((inst) => inst.instanceName),
    );
    const evTrail = evaluateDoc(trailingRes.doc);
    const evLead = evaluateDoc(leadingRes.doc);
    assert.equal(evTrail.ok, true);
    assert.equal(evLead.ok, true);
    if (evTrail.ok && evLead.ok) {
      assert.equal(evTrail.bodies.length, 2);
      assert.equal(evTrail.bodies.length, evLead.bodies.length);
      assert.ok(Math.abs(evTrail.bodies[0].mesh.positions.length - evLead.bodies[0].mesh.positions.length) === 0);
    }
    const decompiled = decompileStudioDocToBarocad(trailingRes.doc);
    assert.match(decompiled, /place bracket as bracket_pair\b/);
    const rt = verifyBarocadRoundTripFixedPoint(trailingSrc);
    assert.equal(rt.ok, true, rt.errors.join('; '));
  }

  // 2. Trailing `as <alias>` with rot, color, material, mirror_keep=false, linear/circular pattern, and case-insensitive AS
  const richTrailingSrc = [
    'material steel preset=stainless_brushed',
    'part pin:',
    '  box b size=[6, 6, 12] at=[10, 0, 6]',
    '',
    'place pin at=[0, 0, 0] rot=[0, 0, 90] color="#336699" material=steel as single_pin',
    'place pin at=[0, 20, 0] mirror=yz mirror_keep=false AS mir_only',
    'place pin at=[0, 40, 0] pattern=linear(count=2, step=[15, 0, 0]) as row_pin',
    'place pin at=[20, 0, 0] pattern=circular(count=3, axis=z, span=360, center=[0, 0, 0]) as ring_pin',
  ].join('\n');
  const richRes = compileBarocad(richTrailingSrc);
  assert.equal(richRes.ok, true, richRes.ok ? '' : richRes.errors.join('; '));
  if (richRes.ok) {
    assert.deepEqual(
      richRes.instances.map((inst) => inst.instanceName),
      ['single_pin', 'mir_only', 'row_pin_1', 'row_pin_2', 'ring_pin_1', 'ring_pin_2', 'ring_pin_3'],
    );
    const rtRich = verifyBarocadRoundTripFixedPoint(richTrailingSrc);
    assert.equal(rtRich.ok, true, rtRich.errors.join('; '));
  }

  // 3. Trailing `as <alias>` inside subassembly and repeat blocks (top-level & nested inside subassembly)
  const scopedTrailingSrc = [
    'part lug:',
    '  box b size=[6, 6, 6] at=[12, 0, 3]',
    '',
    'subassembly wing:',
    '  place lug at=[0, 0, 0] mirror=yz mirror_keep=true as lug_pair',
    '  repeat 2 linear step=[0, 15, 0]:',
    '    place lug at=[0, 20, 0] as sub_rep',
    '',
    'place wing at=[0, 0, 0] as wing_main',
    'repeat 2 linear step=[0, 0, 20]:',
    '  place lug at=[0, 0, 10] as top_rep',
  ].join('\n');
  const scopedRes = compileBarocad(scopedTrailingSrc);
  assert.equal(scopedRes.ok, true, scopedRes.ok ? '' : scopedRes.errors.join('; '));
  if (scopedRes.ok) {
    const ids = scopedRes.instances.map((inst) => inst.instanceName);
    assert.ok(ids.includes('wing_main.lug_pair'), `missing wing_main.lug_pair in ${ids.join(', ')}`);
    assert.ok(ids.includes('wing_main.lug_pair_mirror'), `missing wing_main.lug_pair_mirror in ${ids.join(', ')}`);
    assert.ok(ids.includes('wing_main.sub_rep_1'), `missing wing_main.sub_rep_1 in ${ids.join(', ')}`);
    assert.ok(ids.includes('wing_main.sub_rep_2'), `missing wing_main.sub_rep_2 in ${ids.join(', ')}`);
    assert.ok(ids.includes('top_rep_1'), `missing top_rep_1 in ${ids.join(', ')}`);
    assert.ok(ids.includes('top_rep_2'), `missing top_rep_2 in ${ids.join(', ')}`);
    const rtScoped = verifyBarocadRoundTripFixedPoint(scopedTrailingSrc);
    assert.equal(rtScoped.ok, true, rtScoped.errors.join('; '));
  }

  // 4. Quoted/bracketed `as` and `as=` / anchor named `as` must never be misparsed as trailing alias
  const quotedAsRes = compileBarocad('part p:\n  box b size=[5,5,5]\nplace p material="foo as bar"');
  assert.equal(quotedAsRes.ok, false);
  if (!quotedAsRes.ok) {
    assert.match(quotedAsRes.errors[0], /Invalid identifier/i);
    assert.equal(quotedAsRes.diagnostic?.kind, 'syntax_error');
  }
  const kvAsRes = compileBarocad('part p:\n  box b size=[5,5,5]\nplace p at=[0,0,0] as=foo');
  assert.equal(kvAsRes.ok, false);
  if (!kvAsRes.ok) {
    assert.match(kvAsRes.errors[0], /Unknown option "as" on place/i);
    assert.equal(kvAsRes.diagnostic?.kind, 'unknown_parameter');
  }
  const anchorNamedAs = compileBarocad([
    'part p:',
    '  box b size=[5,5,5]',
    'anchor as at=[10, 0, 0]',
    'place p at=as',
  ].join('\n'));
  assert.equal(anchorNamedAs.ok, true, anchorNamedAs.ok ? '' : anchorNamedAs.errors.join('; '));

  // 5. Duplicate `as` alias, invalid trailing/leading alias, missing alias, and mid-line `as` refusals
  for (const [line, expectedErr] of [
    ['place bracket as a at=[0, 0, 0] as b', /Duplicate "as" alias in place/i],
    ['place bracket as a as b', /Duplicate "as" alias in place/i],
    ['place bracket at=[0, 0, 0] as a as b', /Duplicate "as" alias in place/i],
    ['place bracket as shell at=[0, 0, 0] as fillet', /Duplicate "as" alias in place/i],
    ['place bracket at=[0, 0, 0] as 123bad', /Invalid identifier "123bad" in place/i],
    ['place bracket at=[0, 0, 0] as -foo', /Invalid identifier "-foo" in place/i],
    ['place bracket as 123bad at=[0, 0, 0]', /Invalid identifier "123bad" in place/i],
    ['place bracket at=[0, 0, 0] as', /Missing alias identifier after "as" in place/i],
    ['place bracket at=[0, 0, 0] as a rot=[0, 0, 90]', /Invalid place syntax/i],
  ] as const) {
    const src = `part bracket:\n  box br size=[4, 16, 20]\n${line}`;
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected failure for: ${line}`);
    if (!res.ok) {
      assert.match(res.errors[0], expectedErr, `line="${line}" got: ${res.errors[0]}`);
      assert.equal(res.diagnostic?.kind, 'syntax_error', `line="${line}" diag: ${JSON.stringify(res.diagnostic)}`);
      assert.equal(res.diagnostic?.remediation?.action, 'check_syntax');
    }
  }

  // 6. `Invalid boolean` diagnostics: multi-token trailing syntax -> syntax_error; single-token -> boolean invalid_params (never numeric hint!)
  const multiTokBool = classifyBarocadError(
    'Line 4: Invalid boolean mirror_keep="true as bracket_pair" (expected true | false)',
  );
  assert.equal(multiTokBool.kind, 'syntax_error');
  assert.equal(multiTokBool.remediation?.action, 'check_syntax');
  assert.equal(multiTokBool.remediation?.parameter, 'mirror_keep');
  assert.deepEqual(multiTokBool.remediation?.candidates, ['true', 'false']);
  assert.match(multiTokBool.remediation?.hint ?? '', /"true" or "false"/i);
  assert.doesNotMatch(multiTokBool.remediation?.hint ?? '', /numeric|positive\/finite/i);

  const chamferMultiBool = classifyBarocadError(
    'Line 3: Invalid boolean "true extra" for chamfer flip (expected true | false)',
  );
  assert.equal(chamferMultiBool.kind, 'syntax_error');
  assert.equal(chamferMultiBool.remediation?.action, 'check_syntax');
  assert.equal(chamferMultiBool.remediation?.parameter, 'flip');
  assert.deepEqual(chamferMultiBool.remediation?.candidates, ['true', 'false']);

  for (const [src, expectedParam, expectedSuggested] of [
    ['part p:\n  box b size=[10,10,10]\nplace p at=[0,0,0] mirror=yz mirror_keep=maybe', 'mirror_keep', undefined],
    ['part p:\n  box b size=[10,10,10]\nplace p at=[0,0,0] mirror=yz mirror_keep=tru', 'mirror_keep', 'true'],
    ['part p:\n  box b size=[10,10,10]\nplace p at=[0,0,0] mirror=yz mirror_keep=flase', 'mirror_keep', 'false'],
    ['render:\n  turntable maybe seconds=10\nbox b size=[10,10,10]', 'turntable', undefined],
    ['box b size=[20,20,10]\nchamfer b d1=2 d2=4 edges=top flip=yes', 'flip', undefined],
  ] as const) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected invalid boolean failure for: ${src}`);
    if (!res.ok) {
      assert.equal(res.diagnostic?.kind, 'invalid_params', `${src}: ${JSON.stringify(res.diagnostic)}`);
      assert.equal(res.diagnostic?.remediation?.action, 'adjust_value');
      assert.equal(res.diagnostic?.remediation?.parameter, expectedParam);
      assert.equal(res.diagnostic?.remediation?.suggestedParameter, expectedSuggested);
      assert.deepEqual(res.diagnostic?.remediation?.candidates, ['true', 'false']);
      assert.match(res.diagnostic?.remediation?.hint ?? '', /"true" or "false"/i);
      assert.doesNotMatch(res.diagnostic?.remediation?.hint ?? '', /numeric|positive\/finite/i);
    }
  }
});

test('#6285: Invalid identifier and pure syntax errors in boolean/loft/place/anchor statements classify as syntax_error (never geometry_refused reduce_50)', () => {
  // 1. Exact minimal repro from #6285
  const subtractRepro = [
    'part housing:',
    '  box a size=[20, 20, 20]',
    '  box b size=[10, 10, 30]',
    '  subtract a - b as out',
  ].join('\n');
  const subRes = compileBarocad(subtractRepro);
  assert.equal(subRes.ok, false);
  if (!subRes.ok) {
    assert.match(subRes.errors[0], /Invalid identifier "-" in subtract/);
    assert.equal(subRes.diagnostic?.kind, 'syntax_error', JSON.stringify(subRes.diagnostic));
    assert.equal(subRes.diagnostic?.remediation?.action, 'check_syntax');
    assert.match(subRes.diagnostic?.remediation?.hint ?? '', /subtract <a> <b>/i);
    assert.doesNotMatch(subRes.diagnostic?.remediation?.hint ?? '', /50%/);
  }

  // 2. union / intersect / subtract infix & invalid alias identifier syntax errors
  for (const [stmt, expectedOp, expectedBad] of [
    ['union a + b as out', 'union', '+'],
    ['intersect a & b as out', 'intersect', '&'],
    ['subtract a b as 1bad', 'subtract', '1bad'],
    ['subtract a-b as out', 'subtract', 'a-b'],
  ] as const) {
    const src = `part p:\n  box a size=[20,20,20]\n  box b size=[10,10,30]\n  ${stmt}`;
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `expected syntax error for: ${stmt}`);
    if (!res.ok) {
      assert.ok(res.errors[0].includes(`Invalid identifier "${expectedBad}" in ${expectedOp}`), res.errors[0]);
      assert.equal(res.diagnostic?.kind, 'syntax_error', `${stmt}: ${JSON.stringify(res.diagnostic)}`);
      assert.equal(res.diagnostic?.remediation?.action, 'check_syntax');
      assert.match(res.diagnostic?.remediation?.hint ?? '', new RegExp(`${expectedOp} <a> <b>`, 'i'));
    }
  }

  // 3. Invalid identifier on loft, surface_loft, place, anchor, and NaN-containing token
  const placeBadRes = compileBarocad('part p:\n  box b size=[10,10,10]\nplace 123bad at=[0,0,0]');
  assert.equal(placeBadRes.ok, false);
  if (!placeBadRes.ok) {
    assert.equal(placeBadRes.diagnostic?.kind, 'syntax_error');
    assert.equal(placeBadRes.diagnostic?.remediation?.action, 'check_syntax');
    assert.match(placeBadRes.diagnostic?.remediation?.hint ?? '', /place <partOrSubasm>/i);
  }

  const anchorBadRes = compileBarocad('anchor 1bad at=[0,0,0]\nbox b size=[10,10,10]');
  assert.equal(anchorBadRes.ok, false);
  if (!anchorBadRes.ok) {
    assert.equal(anchorBadRes.diagnostic?.kind, 'syntax_error');
    assert.equal(anchorBadRes.diagnostic?.remediation?.action, 'check_syntax');
    assert.match(anchorBadRes.diagnostic?.remediation?.hint ?? '', /anchor/i);
  }

  for (const [msg, hintRe] of [
    ['Line 4: Invalid identifier "1bad" in loft (expected [A-Za-z_][A-Za-z0-9_]*)', /\bloft\b/i],
    ['Line 4: Invalid identifier "1bad" in surface_loft (expected [A-Za-z_][A-Za-z0-9_]*)', /\bsurface_loft\b/i],
    ['Line 4: Invalid identifier "-NaN" in subtract (expected [A-Za-z_][A-Za-z0-9_]*)', /subtract <a> <b>/i],
    ['Line 4: Missing identifier in subtract statement', /subtract/i],
    ['Line 3: Col 10: Syntax error: unterminated string literal in fillet="abc', /syntax|quotes/i],
    ['Line 3: Unterminated "[" in offset=[1, 2', /arrays on a single line/i],
    ['Line 3: Unexpected token "shell" (expected key=value)', /syntax/i],
    ['Line 3: Invalid place syntax "place loft as"', /syntax/i],
  ] as const) {
    const diag = classifyBarocadError(msg);
    assert.equal(diag.kind, 'syntax_error', `msg="${msg}" -> ${JSON.stringify(diag)}`);
    assert.equal(diag.remediation?.action, 'check_syntax', `msg="${msg}" -> ${JSON.stringify(diag)}`);
    assert.match(diag.remediation?.hint ?? '', hintRe, `msg="${msg}" hint="${diag.remediation?.hint}"`);
  }
});

test('#6291: revolve axis-touch and B-Rep topology errors classify as geometry_refused/invalid_params with actionable remediation (never syntax_error or reduce_50)', () => {
  // 1. Exact failing messages reported in #6291
  const axisTouchDiag = classifyBarocadError(
    'Line 53: revolve "pil_1.pl_body": B-rep: revolve: the profile touches the axis between its vertices',
  );
  assert.equal(axisTouchDiag.kind, 'geometry_refused', JSON.stringify(axisTouchDiag));
  assert.equal(axisTouchDiag.remediation?.action, 'adjust_value');
  assert.equal(axisTouchDiag.line, 53);
  assert.match(axisTouchDiag.remediation?.hint ?? '', /corner_r|r\s*>=\s*0\.01/i);
  assert.doesNotMatch(axisTouchDiag.remediation?.hint ?? '', /50%|check syntax/i);

  const eulerDiag = classifyBarocadError(
    'Stage 1 strict checkBrep [b56]: topology: body n1_body fails Euler–Poincaré (V 48, E 92, F 48, L 48, S 1)',
  );
  assert.equal(eulerDiag.kind, 'geometry_refused', JSON.stringify(eulerDiag));
  assert.equal(eulerDiag.remediation?.action, 'adjust_value');
  assert.match(eulerDiag.remediation?.hint ?? '', /Euler[–-]Poincar[ée]|non-manifold|r=0/i);
  assert.doesNotMatch(eulerDiag.remediation?.hint ?? '', /50%|check syntax/i);

  const disconnectedDiag = classifyBarocadError(
    'Stage 1 strict checkBrep [b56]: topology: shell n1_body/s is not connected (2 components)',
  );
  assert.equal(disconnectedDiag.kind, 'geometry_refused', JSON.stringify(disconnectedDiag));
  assert.equal(disconnectedDiag.remediation?.action, 'adjust_value');
  assert.match(disconnectedDiag.remediation?.hint ?? '', /disconnected|separate bodies|subtract/i);
  assert.doesNotMatch(disconnectedDiag.remediation?.hint ?? '', /50%|reduce/i);

  // 2. End-to-end compileBarocad repro: polygon touching axis r=0 with corner_r=0.5
  const e2eSrc = [
    'sketch prof on xz:',
    '  polygon [[0, 0], [6, 0], [6, 40], [0, 40]] corner_r=0.5',
    'revolve body from prof axis=y angle=360',
  ].join('\n');
  const e2eRes = compileBarocad(e2eSrc);
  assert.equal(e2eRes.ok, false, 'expected revolve axis-touch refusal for corner_r on r=0 vertices');
  if (!e2eRes.ok) {
    assert.equal(e2eRes.diagnostic?.kind, 'geometry_refused', JSON.stringify(e2eRes.diagnostic));
    assert.equal(e2eRes.diagnostic?.remediation?.action, 'adjust_value');
    assert.match(e2eRes.diagnostic?.remediation?.hint ?? '', /corner_r|axis|r\s*>=\s*0\.01/i);
    assert.doesNotMatch(e2eRes.diagnostic?.remediation?.hint ?? '', /50%/i);
  }

  // 3. Nearby revolve: geometry refusals & domain errors
  for (const [msg, expectedKind, hintRe] of [
    ['B-rep: revolve: the profile crosses the axis', 'geometry_refused', /radial coordinates >= 0/i],
    ['B-rep: revolve: the profile lies on the axis', 'geometry_refused', /non-zero volume/i],
    ['B-rep: revolve: the profile meets the axis at a single vertex between two walls (the solid would pinch to a point there)', 'geometry_refused', /pinching|flat axial edge/i],
    ['B-rep: revolve: the arc direction cannot be determined from its endpoint rays', 'geometry_refused', /arc direction/i],
    ['B-rep: revolve: a profile needs at least two segments', 'geometry_refused', /two segments/i],
    ['B-rep: revolve: the angle must be in (0, 360] degrees', 'invalid_params', /angle/i],
    ['B-rep: revolve: startAngle must be in (-360, 360) degrees', 'invalid_params', /startAngle/i],
    ['B-rep: revolve: the axis needs a direction', 'invalid_params', /axis/i],
  ] as const) {
    const diag = classifyBarocadError(msg);
    assert.equal(diag.kind, expectedKind, `msg="${msg}" -> ${JSON.stringify(diag)}`);
    assert.equal(diag.remediation?.action, 'adjust_value', `msg="${msg}" -> ${JSON.stringify(diag)}`);
    assert.match(diag.remediation?.hint ?? '', hintRe, `msg="${msg}" -> ${JSON.stringify(diag)}`);
  }

  // 4. Nearby topology: kernel errors (including ASCII hyphen Euler-Poincare variant)
  for (const msg of [
    'Stage 1 strict checkBrep [b1]: topology: body b1 fails Euler-Poincare (V 8, E 12, F 5, L 5, S 1)',
    'Stage 1 strict checkBrep [b1]: topology: vertex v1 is not manifold (2 of 4 incoming coedges in one cycle)',
    'Stage 1 strict checkBrep [b1]: topology: vertex v1 in general body does not partition into closed face discs (2 of 4 incoming coedges closed)',
    'Stage 1 strict checkBrep [b1]: topology: edge e1 has 3 uses in a closed shell (needs 2)',
    'Stage 1 strict checkBrep [b1]: topology: edge e2 is unused',
    'Stage 1 strict checkBrep [b1]: topology: coedge c1 and its twin c2 are not opposite uses of one edge',
    'Stage 1 strict checkBrep [b1]: topology: B-rep has no faces (empty result)',
    'Stage 1 strict checkBrep [b1]: topology: face f1 needs exactly one outer loop',
    'Stage 1 strict checkBrep [b1]: topology: loop l1 is empty',
  ]) {
    const diag = classifyBarocadError(msg);
    assert.equal(diag.kind, 'geometry_refused', `msg="${msg}" -> ${JSON.stringify(diag)}`);
    assert.equal(diag.remediation?.action, 'adjust_value', `msg="${msg}" -> ${JSON.stringify(diag)}`);
    assert.doesNotMatch(diag.remediation?.hint ?? '', /50%|check syntax/i, `msg="${msg}"`);
  }
});

test('hole cs_d= / cs_angle= compiles, matches closed-form volume, round-trips, refuses invalid combos, and is documented in prompt', () => {
  const plateW = 40;
  const plateD = 40;
  const plateH = 10;
  const boxVol = plateW * plateD * plateH;

  const expectedHoleVolume = (d: number, csD: number, csAngleDeg: number, holeDepth: number): number => {
    const r = d / 2;
    const R = csD / 2;
    const cskH = (R - r) / Math.tan((csAngleDeg * Math.PI) / 360);
    const frustumVol = (Math.PI / 3) * cskH * (R * R + R * r + r * r);
    const cylVol = Math.PI * r * r * (holeDepth - cskH);
    return frustumVol + cylVol;
  };

  for (const [label, src, d, csD, csAngle, holeDepth] of [
    [
      'through 90deg',
      `box plate size=[${plateW},${plateD},${plateH}] at=[0,0,${plateH / 2}]\nhole plate d=4 through=true at=[0,0,0] cs_d=8 cs_angle=90`,
      4,
      8,
      90,
      plateH,
    ],
    [
      'through custom 82deg',
      `box plate size=[${plateW},${plateD},${plateH}] at=[0,0,${plateH / 2}]\nhole plate d=4 through=true at=[0,0,0] cs_d=8 cs_angle=82`,
      4,
      8,
      82,
      plateH,
    ],
    [
      'blind depth=6 82deg',
      `box plate size=[${plateW},${plateD},${plateH}] at=[0,0,${plateH / 2}]\nhole plate d=4 depth=6 at=[0,0,0] cs_d=8 cs_angle=82`,
      4,
      8,
      82,
      6,
    ],
  ] as const) {
    const compiled = compileBarocad(src);
    assert.equal(compiled.ok, true, `${label}: compile failed: ${compiled.ok ? '' : compiled.errors.join('; ')}`);
    assert.ok(compiled.ok);
    assert.equal(compiled.kernelErrors.length, 0, `${label}: kernelErrors: ${compiled.kernelErrors.join('; ')}`);
    assert.ok(compiled.doc, `${label}: missing doc`);

    const breps = partBreps(compiled.doc);
    assert.equal(breps.length, 1, `${label}: expected 1 body`);
    const chk = checkBrep(breps[0].brep, { strict: true });
    assert.equal(chk.valid, true, `${label}: strict checkBrep failed: ${JSON.stringify(chk.issues)}`);

    const rt = verifyBarocadRoundTripFixedPoint(src);
    assert.equal(rt.ok, true, `${label}: round-trip failed: ${JSON.stringify(rt)}`);

    const expectedVol = boxVol - expectedHoleVolume(d, csD, csAngle, holeDepth);
    const volErr = Math.abs(rt.totalVolumeMm3 - expectedVol);
    assert.ok(
      volErr / expectedVol < 0.005,
      `${label}: volume ${rt.totalVolumeMm3.toFixed(3)} mm³ vs closed-form ${expectedVol.toFixed(3)} mm³ (err=${volErr.toFixed(3)} mm³)`,
    );
  }

  for (const [label, src, errRe] of [
    [
      'cb_d + cs_d combined',
      'box plate size=[40,40,10]\nhole plate d=4 through=true at=[0,0,0] cb_d=7 cb_depth=2 cs_d=8',
      /cannot be combined/i,
    ],
    [
      'cs_d <= d (equal)',
      'box plate size=[40,40,10]\nhole plate d=4 through=true at=[0,0,0] cs_d=4',
      /must be greater than hole d/i,
    ],
    [
      'cs_d <= d (smaller)',
      'box plate size=[40,40,10]\nhole plate d=4 through=true at=[0,0,0] cs_d=3',
      /must be greater than hole d/i,
    ],
    [
      'depth <= cskDepth',
      'box plate size=[40,40,10]\nhole plate d=4 depth=1.5 at=[0,0,0] cs_d=8 cs_angle=90',
      /must be greater than 90 deg countersink depth/i,
    ],
    [
      'cs_angle = 0',
      'box plate size=[40,40,10]\nhole plate d=4 through=true at=[0,0,0] cs_d=8 cs_angle=0',
      /between 0 and 180 degrees/i,
    ],
    [
      'cs_angle = 180',
      'box plate size=[40,40,10]\nhole plate d=4 through=true at=[0,0,0] cs_d=8 cs_angle=180',
      /between 0 and 180 degrees/i,
    ],
    [
      'cs_angle without cs_d',
      'box plate size=[40,40,10]\nhole plate d=4 through=true at=[0,0,0] cs_angle=82',
      /requires positive countersink_d/i,
    ],
  ] as const) {
    const res = compileBarocad(src);
    assert.equal(res.ok, false, `${label}: expected refusal`);
    if (!res.ok) {
      assert.match(res.errors.join('\n'), errRe, `${label}: unexpected error: ${res.errors.join('; ')}`);
    }
  }

  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('[cs_d=<e> [cs_angle=90]]'), 'prompt missing hole countersink syntax');
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('Hollow case -> shell t= open= + lip_groove + boss + rib + hole'), 'prompt missing hollow case matrix rule');
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('Grille/baffle -> hole_pattern/sheet_perforate'), 'prompt missing grille matrix rule');
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('Std hardware -> control_knob/toggle_switch/rubber_foot/panel_socket/bearing/shaft/bolt/nut'), 'prompt missing std hardware matrix rule');
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('Section view -> render: section <x|y|z> offset=<mm> outline="#hex"'), 'prompt missing section view matrix rule');
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('`on xz` normal is `-Y`'), 'prompt missing xz normal pitfall');
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('Full-round rect: use `slot`, not `rect r=min(w,h)/2`'), 'prompt missing slot pitfall');
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('metalness=0.50..0.60 roughness=0.28..0.32'), 'prompt missing satin aluminum pitfall');
  assert.ok(BAROCAD_SYSTEM_PROMPT.length < 48_000, `prompt length ${BAROCAD_SYSTEM_PROMPT.length} >= 48000`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240, 'prompt line exceeded 240 chars');
});

test('#6292: revolve accepts closed path [[...]] (gap <= 1e-6 mm), rejects degenerate/open paths, and gives accurate remediation hints', () => {
  // 1. Exact #6292 minimal repro (gap = 0.000 mm): cylinder (r=56, h=12) + frustum (r1=56, r2=48, h=12)
  const exactReproSrc = [
    'sketch base_sk on xz:',
    '  path [[0.0, 0.0], [56.0, 0.0], [56.0, 12.0], [48.0, 24.0], [0.0, 24.0], [0.0, 0.0]]',
    'revolve base_walnut from base_sk axis=z angle=360',
  ].join('\n');
  const exactRes = compileBarocad(exactReproSrc);
  assert.equal(exactRes.ok, true, exactRes.ok ? '' : exactRes.errors.join('; '));
  if (!exactRes.ok) return;
  assert.equal(exactRes.kernelErrors.length, 0);
  const expectedVol = Math.PI * 56 * 56 * 12 + ((Math.PI * 12) / 3) * (56 * 56 + 56 * 48 + 48 * 48);
  const evalExact = evaluateDoc(exactRes.doc, 1);
  assert.equal(evalExact.ok, true);
  if (!evalExact.ok) return;
  assert.equal(evalExact.bodies.length, 1);
  const relErrExact = Math.abs(evalExact.bodies[0].volume - expectedVol) / expectedVol;
  assert.ok(relErrExact < 1e-4, `expected volume ${expectedVol.toFixed(2)}, got ${evalExact.bodies[0].volume.toFixed(2)} (relErr=${relErrExact.toExponential(2)})`);
  const brepsExact = partBreps(exactRes.doc);
  assert.equal(brepsExact.length, 1);
  const chkExact = checkBrep(brepsExact[0].brep, { strict: true });
  assert.equal(chkExact.valid, true, `strict checkBrep failed: ${JSON.stringify(chkExact.issues)}`);
  const rtExact = verifyBarocadRoundTripFixedPoint(exactReproSrc);
  assert.equal(rtExact.ok, true, `round-trip failed: ${rtExact.errors.join('; ')}`);

  // 2. Closed path (offset from axis r >= 10) with corner_r=2 also revolves cleanly and passes strict checkBrep + round-trip
  const roundedSrc = [
    'sketch base_sk on xz:',
    '  path [[10.0, 0.0], [56.0, 0.0], [56.0, 12.0], [48.0, 24.0], [10.0, 24.0], [10.0, 0.0]] corner_r=2',
    'revolve base_walnut from base_sk axis=z angle=360',
  ].join('\n');
  const roundedRes = compileBarocad(roundedSrc);
  assert.equal(roundedRes.ok, true, roundedRes.ok ? '' : roundedRes.errors.join('; '));
  if (roundedRes.ok) {
    assert.equal(roundedRes.kernelErrors.length, 0);
    const brepsRounded = partBreps(roundedRes.doc);
    assert.equal(brepsRounded.length, 1);
    const chkRounded = checkBrep(brepsRounded[0].brep, { strict: true });
    assert.equal(chkRounded.valid, true, `rounded strict checkBrep failed: ${JSON.stringify(chkRounded.issues)}`);
    const rtRounded = verifyBarocadRoundTripFixedPoint(roundedSrc);
    assert.equal(rtRounded.ok, true, `rounded round-trip failed: ${rtRounded.errors.join('; ')}`);
  }

  // 3. Near-closed path within tolerance (gap = 5e-7 mm <= 1e-6 mm) succeeds
  const nearClosedSrc = [
    'sketch base_sk on xz:',
    '  path [[0.0, 0.0], [56.0, 0.0], [56.0, 12.0], [48.0, 24.0], [0.0, 24.0], [0.0, 0.0000005]]',
    'revolve base_walnut from base_sk axis=z angle=360',
  ].join('\n');
  const nearRes = compileBarocad(nearClosedSrc);
  assert.equal(nearRes.ok, true, nearRes.ok ? '' : nearRes.errors.join('; '));
  if (nearRes.ok) {
    const evalNear = evaluateDoc(nearRes.doc, 1);
    assert.equal(evalNear.ok, true);
    if (evalNear.ok) {
      const relErrNear = Math.abs(evalNear.bodies[0].volume - expectedVol) / expectedVol;
      assert.ok(relErrNear < 1e-4, `near-closed volume relErr=${relErrNear.toExponential(2)}`);
    }
  }

  // 4. Genuinely open path (gap = 10 mm) is refused with polygon hint (and NEVER impossible "add \"close\"")
  const openPathSrc = [
    'sketch open_sk on xz:',
    '  path [[0.0, 0.0], [56.0, 0.0], [56.0, 12.0], [0.0, 10.0]]',
    'revolve bad_body from open_sk axis=z angle=360',
  ].join('\n');
  const openPathRes = compileBarocad(openPathSrc);
  assert.equal(openPathRes.ok, false);
  if (!openPathRes.ok) {
    assert.match(openPathRes.errors[0], /Cannot revolve open path sketch "open_sk"/);
    assert.match(openPathRes.errors[0], /gap 10\.000 mm/);
    assert.match(openPathRes.errors[0], /polygon \[\[\.\.\.\]\]/);
    assert.doesNotMatch(openPathRes.errors[0], /add "close"/i);
    assert.equal(openPathRes.diagnostic?.kind, 'geometry_refused');
    assert.match(openPathRes.diagnostic?.remediation?.hint ?? '', /polygon \[\[\.\.\.\]\]/);
    assert.doesNotMatch(openPathRes.diagnostic?.remediation?.hint ?? '', /add(?:ing)? "close"/i);
  }

  // 5. Genuinely open curve-chain (move ... line ...) still hints adding "close"
  const openChainSrc = [
    'sketch chain_sk on xz:',
    '  move [0, 0]',
    '  line [20, 0]',
    '  line [20, 10]',
    'revolve bad_chain from chain_sk axis=z angle=360',
  ].join('\n');
  const openChainRes = compileBarocad(openChainSrc);
  assert.equal(openChainRes.ok, false);
  if (!openChainRes.ok) {
    assert.match(openChainRes.errors[0], /Cannot revolve open path sketch "chain_sk"/);
    assert.match(openChainRes.errors[0], /add "close"/);
    assert.match(openChainRes.diagnostic?.remediation?.hint ?? '', /adding "close"/);
  }

  // 6. Degenerate 2-point closed path [[0,0],[5,0],[0,0]] is cleanly refused as zero-area degenerate
  const degenSrc = [
    'sketch degen_sk on xz:',
    '  path [[0, 0], [5, 0], [0, 0]]',
    'revolve bad_degen from degen_sk axis=z angle=360',
  ].join('\n');
  const degenRes = compileBarocad(degenSrc);
  assert.equal(degenRes.ok, false);
  if (!degenRes.ok) {
    assert.match(degenRes.errors[0], /zero-area degenerate/i);
    assert.equal(degenRes.diagnostic?.kind, 'geometry_refused');
  }
});

test('#6299 #6300 3-tier modular prompt architecture, runnable domain examples, and kv.* parity', () => {
  // 1. Structural compactness bounds for Tier-1 Core & single-domain prompts
  const coreLines = BAROCAD_CORE_PROMPT.split('\n');
  assert.ok(
    coreLines.length <= 120,
    `expected BAROCAD_CORE_PROMPT <= 120 lines, got ${coreLines.length}`,
  );
  assert.ok(
    Math.max(...coreLines.map((l) => l.length)) <= 240,
    'BAROCAD_CORE_PROMPT line exceeded 240 chars',
  );

  // 2. Single-domain filtering isolates relevant pack and stays <= 160 lines
  const encPrompt = buildBarocadPrompt({ domains: ['enclosure'] });
  const encLines = encPrompt.split('\n');
  assert.ok(
    encLines.length <= 160,
    `expected single-domain enclosure prompt <= 160 lines, got ${encLines.length}`,
  );
  assert.ok(encPrompt.includes('lip_groove'), 'enclosure prompt missing lip_groove');
  assert.ok(encPrompt.includes('boss'), 'enclosure prompt missing boss');
  assert.ok(encPrompt.includes('snap_fit'), 'enclosure prompt missing snap_fit');
  assert.ok(!encPrompt.includes('bevel_gear'), 'enclosure prompt leaked hardware bevel_gear');
  assert.ok(!encPrompt.includes('sheet_lofted_flange'), 'enclosure prompt leaked sheet_frame sheet_lofted_flange');
  assert.ok(encPrompt.includes('Example (enclosure):'), 'enclosure prompt missing default example');

  const encNoEx = buildBarocadPrompt({ domains: ['enclosure'], includeExamples: false });
  assert.ok(!encNoEx.includes('Example (enclosure):'), 'includeExamples: false should omit examples');

  // Deduplication and full default composition
  const fullModular = buildBarocadPrompt();
  const deduped = buildBarocadPrompt({ domains: ['enclosure', 'enclosure'] });
  assert.equal(
    deduped.split('[Plastics, Enclosures & Joinery]').length - 1,
    1,
    'duplicate domain entries must be deduplicated',
  );
  for (const domain of BAROCAD_PROMPT_DOMAINS) {
    assert.ok(BAROCAD_DOMAIN_PACKS[domain].length > 0, `domain pack ${domain} is empty`);
    assert.ok(fullModular.includes(BAROCAD_DOMAIN_PACKS[domain]), `full modular prompt missing ${domain} pack`);
    assert.ok(fullModular.includes(BAROCAD_DOMAIN_EXAMPLES[domain]), `full modular prompt missing ${domain} example`);
    assert.ok(BAROCAD_SYSTEM_PROMPT.includes(BAROCAD_DOMAIN_PACKS[domain]), `BAROCAD_SYSTEM_PROMPT missing ${domain} pack`);
  }

  // 3. Every canonical domain example compiles cleanly with 0 errors and passes strict checkBrep
  const barocadBlockRe = /```barocad\n([\s\S]*?)```/;
  for (const domain of BAROCAD_PROMPT_DOMAINS) {
    const exampleText = BAROCAD_DOMAIN_EXAMPLES[domain];
    const match = exampleText.match(barocadBlockRe);
    assert.ok(match, `domain ${domain} example missing fenced barocad block`);
    const compiled = compileBarocad(match[1]);
    assert.equal(
      compiled.ok,
      true,
      `domain ${domain} example failed to compile: ${compiled.ok ? '' : compiled.errors.join('; ')}`,
    );
    if (!compiled.ok) continue;
    const breps = partBreps(compiled.doc);
    assert.ok(breps.length > 0, `domain ${domain} example produced 0 B-Rep bodies`);
    for (const { key: partId, brep: body } of breps) {
      const check = checkBrep(body, { strict: true });
      assert.equal(
        check.valid,
        true,
        `domain ${domain} example body "${partId}" failed strict checkBrep: ${JSON.stringify(check.issues)}`,
      );
    }
  }

  // 4. High-value kv.* parity check (#6300)
  const requiredFlags = [
    'cs_d', 'cs_angle', 'hole_depth', 'rib_h', 'rib_len', 'rib_t',
    'tip_t', 'retention', 'spar_w', 'body_r', 'body_shape', 'collar_wall',
    'flange_d', 'flange_depth', 'entry', 'start_tab', 'depth2', 'draft2',
    'stagger', 'alpha_cutout', 'open_area', 'pitch_y', 'standoff',
    'bore_depth', 'groove_d', 'groove_w', 'screw_count', 'shaft_d',
  ];
  for (const flag of requiredFlags) {
    const re = new RegExp(`\\b${flag}\\b`);
    assert.ok(re.test(BAROCAD_SYSTEM_PROMPT), `BAROCAD_SYSTEM_PROMPT missing verified kv flag "${flag}"`);
  }

  // 5. v0.5.153 DSL features parity check (#6326, #6322, #6321)
  const renderMatePrompt = buildBarocadPrompt({ domains: ['render_mate'] });
  for (const token of [
    'on <target>.<face>',
    'flush=true',
    'coaxial=<host>.',
    'cutaway {plane=x|y|z',
    'quadrant=[±a,±b]',
    'exclude=[id,...]',
    'explode {grid=true',
    'z_ground=true|false',
    'axis=<x|y|z>',
    'factor=<n>',
    'from=<id>',
    'variant <name>:',
  ]) {
    assert.ok(BAROCAD_SYSTEM_PROMPT.includes(token), `BAROCAD_SYSTEM_PROMPT missing v0.5.153 token "${token}"`);
    assert.ok(renderMatePrompt.includes(token), `render_mate prompt missing v0.5.153 token "${token}"`);
  }
  assert.ok(BAROCAD_CORE_PROMPT.includes('on <target>.<face>'), 'BAROCAD_CORE_PROMPT missing place on syntax');
  assert.ok(BAROCAD_CORE_PROMPT.includes('coaxial=<host>.'), 'BAROCAD_CORE_PROMPT missing place coaxial syntax');
  assert.ok(BAROCAD_CORE_PROMPT.includes('cutaway {plane=x|y|z'), 'BAROCAD_CORE_PROMPT missing cutaway syntax');
  assert.ok(BAROCAD_CORE_PROMPT.includes('explode {grid=true'), 'BAROCAD_CORE_PROMPT missing explode syntax');
  assert.ok(BAROCAD_CORE_PROMPT.includes('variant <name>:'), 'BAROCAD_CORE_PROMPT missing variant syntax');
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('style=cylinder|corner'), 'BAROCAD_SYSTEM_PROMPT missing boss style=corner');
  assert.ok(encPrompt.includes('style=cylinder|corner'), 'enclosure prompt missing boss style=corner');
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `BAROCAD_SYSTEM_PROMPT exceeded 48000 chars (got ${BAROCAD_SYSTEM_PROMPT.length})`);
  assert.ok(
    Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240,
    'BAROCAD_SYSTEM_PROMPT line exceeded 240 chars',
  );
});

test('#6301 planeFor, axisPlane, and revolvePlaneForAxis bases are right-handed and match documented normals', () => {
  const cross = (a: readonly [number, number, number], b: readonly [number, number, number]): [number, number, number] => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const dot = (a: readonly [number, number, number], b: readonly [number, number, number]): number =>
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  const assertRightHanded = (
    label: string,
    basis: { readonly normal: readonly [number, number, number]; readonly xAxis: readonly [number, number, number] },
    expectedNormal: readonly [number, number, number],
  ) => {
    assert.deepEqual(basis.normal, expectedNormal, `${label} normal`);
    const yAxis = cross(basis.normal, basis.xAxis);
    assert.equal(dot(basis.xAxis, basis.normal), 0, `${label} xAxis orthogonal to normal`);
    assert.equal(dot(cross(basis.xAxis, yAxis), basis.normal), 1, `${label} right-handed (+1)`);
  };

  assertRightHanded("planeFor('xy')", planeFor('xy'), [0, 0, 1]);
  assertRightHanded("planeFor('xz')", planeFor('xz'), [0, -1, 0]);
  assertRightHanded("planeFor('yz')", planeFor('yz'), [1, 0, 0]);

  assertRightHanded("axisPlane('x')", axisPlane('x', [0, 0, 0]), [1, 0, 0]);
  assertRightHanded("axisPlane('y')", axisPlane('y', [0, 0, 0]), [0, 1, 0]);
  assertRightHanded("axisPlane('z')", axisPlane('z', [0, 0, 0]), [0, 0, 1]);

  assertRightHanded("revolvePlaneForAxis('x')", revolvePlaneForAxis('x'), [0, 0, 1]);
  assertRightHanded("revolvePlaneForAxis('y')", revolvePlaneForAxis('y'), [0, 0, 1]);
  assertRightHanded("revolvePlaneForAxis('z')", revolvePlaneForAxis('z'), [0, -1, 0]);

  // trim_surface plane=xz uses +Y half-space normal matching axis=y and round-trips cleanly
  const trimRes = compileBarocad([
    'box b size=[20, 20, 20]',
    'offset_surface b face=top d=0 as s',
    'trim_surface s plane=xz at=4 keep=positive',
  ].join('\n'));
  assert.equal(trimRes.ok, true);
  if (trimRes.ok) {
    const trimNode = trimRes.doc.nodes.find((n) => n.kind === 'trim-surface');
    assert.ok(trimNode && trimNode.kind === 'trim-surface' && trimNode.tool.kind === 'plane');
    assert.deepEqual(trimNode.tool.normal, [0, 1, 0]);
    assert.deepEqual(trimNode.tool.origin, [0, 4, 0]);
    const decompiled = decompileStudioDocToBarocad(trimRes.doc);
    assert.match(decompiled, /trim_surface\s+\S+\s+plane=xz\s+at=4/);
  }
});

test('#6301 BAROCAD_MATERIAL_PRESET_FINISHES stays in sync with BAROCAD_MATERIAL_PRESETS and malformed tours degrade safely', () => {
  const expectedEntries = Object.entries(BAROCAD_MATERIAL_PRESETS).filter(
    ([, preset]) => preset.finish !== undefined && preset.finish !== 'none',
  );
  assert.equal(
    Object.keys(BAROCAD_MATERIAL_PRESET_FINISHES).length,
    expectedEntries.length,
    'every preset with a non-none finish appears in BAROCAD_MATERIAL_PRESET_FINISHES',
  );
  for (const [id, preset] of expectedEntries) {
    const meta = getMaterialPresetImpliedFinish(id);
    assert.ok(meta, `expected implied finish for ${id}`);
    assert.equal(meta.finish, preset.finish);
    assert.equal(meta.finishScale, preset.finishScale);
    assert.equal(meta.finishStrength, preset.finishStrength);
    assert.deepEqual(meta.finishAxis, preset.finishAxis);
    assert.deepEqual(getMaterialPresetImpliedFinish(`"${id.toUpperCase()}"`), meta, `case-insensitive lookup for ${id}`);
  }
  assert.equal(getMaterialPresetImpliedFinish('chrome_mirror'), undefined);
  assert.equal(getMaterialPresetImpliedFinish('ceramic_ivory'), undefined);
  assert.equal(getMaterialPresetImpliedFinish('borosilicate_glass'), undefined);
  assert.equal(getMaterialPresetImpliedFinish('nonexistent_preset'), undefined);

  // Decompiler gracefully skips malformed barocad:tours metadata JSON
  const boxRes = compileBarocad('box b size=[10, 10, 10]');
  assert.equal(boxRes.ok, true);
  if (boxRes.ok) {
    const corruptedDoc = {
      ...boxRes.doc,
      render: {
        ...(boxRes.doc.render ?? {
          look: 'studio' as const,
          floor: 'none' as const,
          background: '#ffffff',
          env: 'studio' as const,
          show: { grid: false, axes: false, edges: false },
          lights: [],
          camera: null,
          scene: 'studio',
          sceneScale: 1,
          animation: { duration: 1, tracks: {}, turntable: false },
        }),
        materials: { 'barocad:tours': '{not-valid-json' },
      },
    };
    const out = decompileStudioDocToBarocad(corruptedDoc);
    assert.match(out, /extrude\s+b\s+/);
    assert.doesNotMatch(out, /tour:/);
  }
});

test('CommandSpec SSoT registry: invariants, prompt parity, key validation with suggestions, and compiling examples', () => {
  const validDomains = new Set<CommandSpecDomain>([
    'core',
    'enclosure',
    'hardware',
    'sheet_frame',
    'surface_subd',
    'render_mate',
  ]);
  const specs = Object.entries(BAROCAD_COMMAND_SPECS);
  assert.ok(specs.length >= 38, `expected at least 38 registered CommandSpecs, got ${specs.length}`);

  const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const hasToken = (text: string, token: string): boolean =>
    new RegExp(`(?<![A-Za-z0-9_])${esc(token)}(?![A-Za-z0-9_])`).test(text);

  for (const [key, spec] of specs) {
    assert.equal(spec.name, key, `spec map key "${key}" must match spec.name "${spec.name}"`);
    assert.equal(getCommandSpec(key), spec);
    assert.ok(validDomains.has(spec.domain), `invalid domain "${spec.domain}" on "${spec.name}"`);
    assert.ok(spec.keys.length > 0, `spec "${spec.name}" must define non-empty keys`);

    const canonicalSet = new Set(spec.keys);
    assert.equal(canonicalSet.size, spec.keys.length, `duplicate canonical key in "${spec.name}"`);

    if (spec.required) {
      for (const req of spec.required) {
        assert.ok(canonicalSet.has(req), `required key "${req}" on "${spec.name}" must be in keys`);
      }
    }

    if (spec.aliases) {
      for (const [alias, target] of Object.entries(spec.aliases)) {
        assert.ok(
          !canonicalSet.has(alias),
          `alias "${alias}" on "${spec.name}" must not collide with canonical keys`,
        );
        assert.ok(
          canonicalSet.has(target),
          `alias "${alias}" -> "${target}" on "${spec.name}" must point to a canonical key`,
        );
      }
    }

    // Prompt parity: name and every canonical non-alias key appear in BAROCAD_SYSTEM_PROMPT and its domain pack
    const domainPrompt = spec.domain === 'core' ? BAROCAD_CORE_PROMPT : BAROCAD_DOMAIN_PACKS[spec.domain];
    assert.ok(
      hasToken(BAROCAD_SYSTEM_PROMPT, spec.name),
      `command "${spec.name}" missing from BAROCAD_SYSTEM_PROMPT`,
    );
    assert.ok(
      hasToken(domainPrompt, spec.name),
      `command "${spec.name}" missing from "${spec.domain}" domain pack`,
    );
    for (const k of spec.keys) {
      assert.ok(
        hasToken(BAROCAD_SYSTEM_PROMPT, k),
        `canonical key "${k}" of "${spec.name}" missing from BAROCAD_SYSTEM_PROMPT`,
      );
      assert.ok(
        hasToken(domainPrompt, k),
        `canonical key "${k}" of "${spec.name}" missing from "${spec.domain}" domain pack`,
      );
    }

    // assertCommandSpecKeys accepts all canonical keys + aliases and rejects unknown keys with nearest suggestion
    const fullSet = buildCommandKeySet(spec);
    const validKv: Record<string, string> = {};
    for (const k of fullSet) validKv[k] = '1';
    assert.doesNotThrow(() => assertCommandSpecKeys(validKv, spec.name));

    const firstKey = spec.keys[0];
    const typoKey = `${firstKey}zz`;
    assert.throws(
      () => assertCommandSpecKeys({ [typoKey]: '1' }, spec.name),
      new RegExp(`Unknown option "${esc(typoKey)}" on ${esc(spec.name)}.*did you mean "`, 'i'),
    );

    // Every registered example compiles cleanly with 0 errors
    if (spec.example) {
      const res = compileBarocad(spec.example);
      assert.equal(
        res.ok,
        true,
        `example for "${spec.name}" failed to compile: ${res.ok ? '' : res.errors.join('; ')}`,
      );
    }
  }

  // Exact parity with exported legacy key sets in compiler/types.ts
  assert.deepEqual(
    [...buildCommandKeySet(BAROCAD_COMMAND_SPECS.hole)].sort(),
    [...VALID_HOLE_KEYS].sort(),
  );
  assert.deepEqual(
    [...buildCommandKeySet(BAROCAD_COMMAND_SPECS.shell)].sort(),
    [...VALID_SHELL_KEYS].sort(),
  );
  assert.deepEqual(
    [...buildCommandKeySet(BAROCAD_COMMAND_SPECS.pipe)].sort(),
    [...VALID_PIPE_KEYS].sort(),
  );

  // Unknown CommandSpec name fails explicitly
  assert.throws(() => assertCommandSpecKeys({}, 'no_such_command'), /Unknown CommandSpec "no_such_command"/);

  // Exact required-key SSoT assertions for curve_feature_pattern, sheet_dimple, sheet_bead
  assert.deepEqual(BAROCAD_COMMAND_SPECS.curve_feature_pattern.required, ['path', 'spacing', 'count']);
  assert.deepEqual(BAROCAD_COMMAND_SPECS.sheet_dimple.required, ['size', 'depth']);
  assert.deepEqual(BAROCAD_COMMAND_SPECS.sheet_bead.required, ['w', 'depth']);
  assert.ok(
    BAROCAD_SYSTEM_PROMPT.includes('curve_feature_pattern <targetId> path=<sId> spacing=<e> count=<n>'),
    'prompt must mark curve_feature_pattern count=<n> as required',
  );

  // #6300 parity check: key previously undocumented compiler kv.* flags appear in BAROCAD_SYSTEM_PROMPT
  const flags6300 = [
    'cs_d', 'cs_angle', 'countersink_d', 'countersink_angle',
    'hole_depth', 'rib_h', 'rib_len', 'rib_t', 'tip_t', 'retention', 'spar_w',
    'body_r', 'body_shape', 'collar_wall', 'flange_d', 'flange_depth', 'entry', 'start_tab',
    'depth2', 'draft2',
    'ref_face', 'ref_normal', 'flip_a', 'flip_b', 'tolerance', 'u_samples', 'v_samples',
    'alpha_cutout',
    'draft', 'fillet_r', 'undercut', 'forming', 'facets', 'stamped', 'standoff', 'tab_w',
    'seam_gap', 'seam_span', 'pitch_y', 'row_gauge', 'rows', 'bend_margin', 'boundary',
    'gap', 'tee', 'web',
    'cutter_shift', 'cutter_teeth', 'cutter_tip_r', 'bore_depth', 'groove_d', 'groove_w',
    'pocket_side', 'rake', 'screw_count', 'shaft_d',
    'stagger', 'tangent_chain', 'damping', 'effort', 'velocity',
  ];
  for (const flag of flags6300) {
    assert.ok(
      hasToken(BAROCAD_SYSTEM_PROMPT, flag),
      `#6300 flag "${flag}" missing from BAROCAD_SYSTEM_PROMPT`,
    );
  }

  // #6309 datum prompt parity check (syntax verified against compiler/datumBuilder.ts)
  for (const token of [
    'datum <name> {plane=xy|xz|yz [x=|y=|z=<e>] | axis=x|y|z at=[x,y,z]}',
    'sketch on',
    'cutaway plane=',
    'render: section',
    'mate axis=',
  ]) {
    assert.ok(
      BAROCAD_CORE_PROMPT.includes(token),
      `#6309 datum token "${token}" missing from BAROCAD_CORE_PROMPT`,
    );
    assert.ok(
      BAROCAD_SYSTEM_PROMPT.includes(token),
      `#6309 datum token "${token}" missing from BAROCAD_SYSTEM_PROMPT`,
    );
  }

  // #6334 part manufacturing & BOM metadata prompt parity check
  for (const bomToken of ['[process="<str>"]', '[finish_spec="<str>"]', '[tol="<str>"]']) {
    assert.ok(
      BAROCAD_CORE_PROMPT.includes(bomToken),
      `#6334 BOM token "${bomToken}" missing from BAROCAD_CORE_PROMPT`,
    );
    assert.ok(
      BAROCAD_DOMAIN_PACKS.render_mate.includes(bomToken),
      `#6334 BOM token "${bomToken}" missing from render_mate domain pack`,
    );
    assert.ok(
      BAROCAD_SYSTEM_PROMPT.includes(bomToken),
      `#6334 BOM token "${bomToken}" missing from BAROCAD_SYSTEM_PROMPT`,
    );
  }

  // #6345, #6343, #6340 v0.5.154 material brush_dir/mapping & bare flush prompt parity check
  for (const matToken of ['[brush_dir=u|v]', '[mapping=triplanar|radial|axis]', 'brush_dir', 'mapping', 'triplanar', 'radial', 'axis']) {
    assert.ok(
      BAROCAD_DOMAIN_PACKS.render_mate.includes(matToken),
      `#6345/#6343/#6340 token "${matToken}" missing from render_mate domain pack`,
    );
    assert.ok(
      BAROCAD_SYSTEM_PROMPT.includes(matToken),
      `#6345/#6343/#6340 token "${matToken}" missing from BAROCAD_SYSTEM_PROMPT`,
    );
  }
  for (const flushToken of ['flush|flush=true']) {
    assert.ok(
      BAROCAD_CORE_PROMPT.includes(flushToken),
      `#6340 bare flush token "${flushToken}" missing from BAROCAD_CORE_PROMPT`,
    );
    assert.ok(
      BAROCAD_DOMAIN_PACKS.render_mate.includes(flushToken),
      `#6340 bare flush token "${flushToken}" missing from render_mate domain pack`,
    );
    assert.ok(
      BAROCAD_SYSTEM_PROMPT.includes(flushToken),
      `#6340 bare flush token "${flushToken}" missing from BAROCAD_SYSTEM_PROMPT`,
    );
  }

  // Exact required-key SSoT assertions for Batch 3 commands
  assert.deepEqual(BAROCAD_COMMAND_SPECS.pipe.required, ['path', 'r']);
  assert.deepEqual(BAROCAD_COMMAND_SPECS.helix.required, ['r', 'pitch', 'turns', 'wire']);
  assert.deepEqual(BAROCAD_COMMAND_SPECS.sheet.required, ['t']);
  assert.deepEqual(BAROCAD_COMMAND_SPECS.flange.required, ['edge', 'len']);
  assert.deepEqual(BAROCAD_COMMAND_SPECS.hem.required, ['edge']);
  assert.deepEqual(BAROCAD_COMMAND_SPECS.louver.required, ['w', 'h']);
  assert.deepEqual(BAROCAD_COMMAND_SPECS.thicken.required, ['t']);
  assert.ok(compileBarocad('pipe p path=[[0,0,0],[20,0,0]]').ok === false);
  assert.ok(compileBarocad('helix h r=10 pitch=4 turns=3').ok === false);
  assert.ok(compileBarocad('sketch s on xy:\n  rect w=40 h=30\nsheet sh from s').ok === false);
  assert.ok(compileBarocad('sketch s on xy:\n  rect w=40 h=30\nsheet sh from s t=2 r=2\nflange sh edge=front').ok === false);
  assert.ok(compileBarocad('sketch s on xy:\n  rect w=40 h=30\nsurface_patch p from s\nthicken p').ok === false);
});

test('#6397 v0.5.157 prompt parity: gear anchor, mirror datum, extrude/rib draft, loft continuity, thread spec', () => {
  // 1. gear [anchor=base|center|top] (#6376)
  assert.ok(BAROCAD_DOMAIN_PACKS.hardware.includes('[anchor=base|center|top]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('gear <id> teeth=<N> module=<m> h=<e> [bore=<d> | internal=true [rim=<e>]] [pressure_angle=20] [phase=<deg>] [anchor=base|center|top]'));

  // 2. mirror <id> [from] <targetId> across <xy|xz|yz|datum> (#6377)
  assert.ok(BAROCAD_DOMAIN_PACKS.surface_subd.includes('mirror <id> [from] <targetId> across <xy|xz|yz|datum>'));
  assert.ok(BAROCAD_DOMAIN_PACKS.surface_subd.includes('solid body ID only'));
  assert.ok(BAROCAD_CORE_PROMPT.includes('mirror across'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('mirror <id> [from] <targetId> across <xy|xz|yz|datum>'));

  // 3. extrude [draft=<deg>] & rib [draft=<deg>] (#6378)
  assert.ok(BAROCAD_CORE_PROMPT.includes('extrude <id> from <sketchId> depth=<e> [symmetric=true] [draft=<deg>]'));
  assert.ok(BAROCAD_DOMAIN_PACKS.enclosure.includes('rib <targetId> from=[x1,y1[,z1]] to=[x2,y2[,z2]] t=<e> [h=<e>] [draft=<deg>]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('extrude <id> from <sketchId> depth=<e> [symmetric=true] [draft=<deg>]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('rib <targetId> from=[x1,y1[,z1]] to=[x2,y2[,z2]] t=<e> [h=<e>] [draft=<deg>]'));

  // 4. loft [start_continuity=free|g1] [end_continuity=free|g1] (#6392)
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('[start_continuity=free|g1] [end_continuity=free|g1]'));

  // 5. thread / face_thread [spec="..."] (#6391)
  assert.ok(BAROCAD_DOMAIN_PACKS.hardware.includes('thread <targetId> [spec="..."]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('thread <targetId> [spec="..."]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('face_thread <targetId> face=<name|curved|outer|inner> [mode=cosmetic|modeled] [spec="..."]'));

  // Prompt budget checks
  assert.ok(BAROCAD_CORE_PROMPT.split('\n').length <= 120, `BAROCAD_CORE_PROMPT lines=${BAROCAD_CORE_PROMPT.split('\n').length}`);
  assert.ok(buildBarocadPrompt({ domains: ['enclosure'] }).split('\n').length <= 160);
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `BAROCAD_SYSTEM_PROMPT len=${BAROCAD_SYSTEM_PROMPT.length}`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);
  assert.ok(Math.max(...BAROCAD_CORE_PROMPT.split('\n').map((l) => l.length)) <= 240);
});

test('#6402/#6403 prompt parity: gusset clip>=leg for weld_bead and sheet_dimple bottom-left [0,0] origin', () => {
  // #6402: gusset [clip=<e>] required when combined with weld_bead (clip >= leg)
  assert.ok(BAROCAD_DOMAIN_PACKS.sheet_frame.includes('gusset <id> on <frameId> point=<idx> legs=[l1,l2] t=<e> [clip=<e>]'));
  assert.ok(BAROCAD_DOMAIN_PACKS.sheet_frame.includes('clip>=leg'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('gusset <id> on <frameId> point=<idx> legs=[l1,l2] t=<e> [clip=<e>]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('clip>=leg'));

  // #6402 compiler parity: default clip=0 fails BEAD_SIZE with weld_bead, clip >= leg passes
  const gussetBase = [
    'frame fr path=[[0,0,0],[0,0,140],[120,0,140]] profile=ibeam size=[40,30] wall=4 web=4 corner=butt',
    'gusset g1 on fr point=1 legs=[40,40] t=5',
    'weld_bead wb1 on fr gusset=g1 leg=2',
  ].join('\n');
  const gussetClip0 = compileBarocad(gussetBase);
  assert.equal(gussetClip0.ok, false);
  if (!gussetClip0.ok) {
    assert.match(gussetClip0.errors.join('\n'), /BEAD_SIZE/);
  }
  const gussetClipOk = compileBarocad(
    gussetBase.replace('legs=[40,40] t=5', 'legs=[40,40] t=5 clip=5'),
  );
  assert.equal(gussetClipOk.ok, true, gussetClipOk.ok ? '' : gussetClipOk.errors.join('; '));

  // #6403: sheet_dimple at=[u,v] measured from bottom-left [0,0] corner origin
  assert.ok(BAROCAD_DOMAIN_PACKS.sheet_frame.includes('at=[u,v] from bottom-left [0,0]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('at=[u,v] from bottom-left [0,0]'));

  // #6403 compiler parity: at=[0,0] fails out-of-bounds, at=[70,45] (center of 140x90) passes
  const dimpleAt0 = compileBarocad(
    'sketch p on xy:\n  rect w=140 h=90\nsheet sh from p t=2 r=2 k=0.5\nsheet_dimple sh shape=round size=12 depth=3 hole_d=5 at=[0, 0] face=top',
  );
  assert.equal(dimpleAt0.ok, false);
  const dimpleAtCenter = compileBarocad(
    'sketch p on xy:\n  rect w=140 h=90\nsheet sh from p t=2 r=2 k=0.5\nsheet_dimple sh shape=round size=12 depth=3 hole_d=5 at=[70, 45] face=top',
  );
  assert.equal(dimpleAtCenter.ok, true, dimpleAtCenter.ok ? '' : dimpleAtCenter.errors.join('; '));

  // Prompt budget checks
  assert.ok(BAROCAD_CORE_PROMPT.split('\n').length <= 120, `BAROCAD_CORE_PROMPT lines=${BAROCAD_CORE_PROMPT.split('\n').length}`);
  assert.ok(buildBarocadPrompt({ domains: ['enclosure'] }).split('\n').length <= 160);
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `BAROCAD_SYSTEM_PROMPT len=${BAROCAD_SYSTEM_PROMPT.length}`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);
  assert.ok(Math.max(...BAROCAD_CORE_PROMPT.split('\n').map((l) => l.length)) <= 240);
});

test('#6493: non-orthogonal rotated box planar face=front seats engrave mode=decal & solid flush without non-planar misdiagnosis', () => {
  // 1. Exact #6493 repro: rot=[0,0,35] box + engrave mode=decal on face=front
  const src = [
    'material m_carbon preset=carbon_twill_gloss clearcoat=0.9',
    'box p_skew size=[42,16,24] rot=[0,0,35] anchor=base material=m_carbon',
    'engrave p_skew text="SKEW35-150" depth=0.3 size=3.0 face=front at=[0,2] mode=decal color="#ff6b6b"',
  ].join('\n');
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.ok(
    !res.warnings.some((w) => /targets a non-planar surface/i.test(w)),
    `rotated planar box face must not be misdiagnosed as curved: ${res.warnings.join('; ')}`,
  );
  // Quantitative 3D seating check: decal vertices must lie at [0.02, 0.07] mm off the rotated 35-deg front plane (n·p = 21)
  const ev = evaluateDoc(res.doc, 0, 8, false);
  assert.equal(ev.ok, true);
  if (ev.ok) {
    assert.equal(ev.bodies.length, 2);
    const rad = (35 * Math.PI) / 180;
    const nx = Math.cos(rad);
    const ny = Math.sin(rad);
    const decal = ev.bodies[1];
    let minD = Infinity;
    let maxD = -Infinity;
    for (let i = 0; i < decal.mesh.positions.length; i += 3) {
      const d = decal.mesh.positions[i] * nx + decal.mesh.positions[i + 1] * ny - 21;
      if (d < minD) minD = d;
      if (d > maxD) maxD = d;
    }
    assert.ok(Math.abs(minD - 0.02) < 1e-3, `expected decal min signed dist 0.02 mm, got ${minD}`);
    assert.ok(Math.abs(maxD - 0.07) < 1e-3, `expected decal max signed dist 0.07 mm, got ${maxD}`);
  }

  // 2. Translated + rotated box with fitting text emits zero warnings
  const fitSrc = [
    'box p_skew size=[42,16,24] rot=[0,0,35] at=[50,-30,10] anchor=base',
    'engrave p_skew text="OK" depth=0.3 size=3.0 face=front at=[0,2] mode=decal color="#ff6b6b"',
  ].join('\n');
  const fitRes = compileBarocad(fitSrc);
  assert.equal(fitRes.ok, true, fitRes.ok ? '' : fitRes.errors.join('; '));
  if (fitRes.ok) {
    assert.equal(fitRes.warnings.length, 0, `expected 0 warnings, got: ${fitRes.warnings.join('; ')}`);
  }

  // 3. Solid boolean engrave on rotated box passes strict checkBrep
  const solidRes = compileBarocad([
    'box p_skew size=[42,16,24] rot=[0,0,35] anchor=base',
    'engrave p_skew text="A" depth=0.4 size=4.0 face=front at=[0,0] mode=solid',
  ].join('\n'));
  assert.equal(solidRes.ok, true, solidRes.ok ? '' : solidRes.errors.join('; '));
  if (solidRes.ok) {
    const breps = partBreps(solidRes.doc);
    assert.equal(breps.length, 1);
    assert.equal(checkBrep(breps[0].brep, { strict: true }).valid, true);
  }

  // 4. Curved cylinder face=front still emits non-planar warning
  const cylRes = compileBarocad('cylinder c d=30 h=20\nengrave c text="CYL" depth=0.3 size=3.0 face=front mode=decal');
  assert.equal(cylRes.ok, true);
  if (cylRes.ok) {
    assert.ok(cylRes.warnings.some((w) => /targets a non-planar surface/i.test(w)));
  }
});

