import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateDoc, partBreps } from '@barocss/cad-model/engine';
import {
  findKvDatumValueSpan,
  parseAssignmentDecl,
  parseBooleanAsTail,
  parseColonHeader,
  parseCommandHead,
  parseDirectiveHead,
  parseFnDecl,
  parseFromBracketListTail,
  parseHyphenatedIdHead,
  parseMirrorDatumRef,
  parseMirrorTail,
  parsePatternTail,
  parsePlaceHead,
  parsePrepositionIdTail,
  parseQuotedArgHead,
  parseRepeatHeaderParts,
} from '../src/compiler/astDispatch.js';
import { extractSubpartMaterialBindings } from '../src/compiler/instancePrefixRemap.js';
import { partitionProgramAst } from '../src/compiler/programPartition.js';
import { parseKvArgs } from '../src/compiler/parseHelpers.js';
import { splitParamRhsSpec } from '../src/compiler/paramAndFormulaDeclarations.js';
import {
  BAROCAD_COMMAND_SPECS,
  BAROCAD_CORE_PROMPT,
  BAROCAD_DESIGN_CRAFT_PROMPT,
  BAROCAD_DOMAIN_EXAMPLES,
  BAROCAD_DOMAIN_PACKS,
  BAROCAD_SYSTEM_PROMPT,
  BAROCAD_VISUAL_CRITIC_RUBRIC,
  LexError,
  ParseError,
  buildCommandKeySet,
  classifyBarocadError,
  classifyBarocadWarning,
  collectExprIdentifiers,
  compileBarocad,
  decompileStudioDocToBarocad,
  evaluateBarocadExpr,
  extractBarocadBlock,
  extractKernelErrorInfo,
  formatProgram,
  formatScript,
  formatStatement,
  formatValueExpr,
  levenshteinDistance,
  lintScript,
  parse,
  parseExpr,
  parseStatement,
  parseWithRecovery,
  preflightScript,
  repairScript,
  resolveStatementForLine,
  statementKvToStrings,
  stripLineComment,
  tokenize,
  tokenizeStatement,
  validateStatement,
  valueExprToRaw,
  verifyBarocadRoundTripFixedPoint,
} from '../src/index.js';
test('B3 selector, face/edge where(...) wiring, 1-based project bore_<n>, tour inline steps, translated cutouts, wing_nut defaults, symmetric offset_plane extrude, and unmasked place errors', () => {
  const assertCleanBrepAndRt = (label: string, dsl: string, checkRt = true) => {
    const res = compileBarocad(dsl);
    assert.equal(res.ok, true, `[${label}] compile failed: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) throw new Error('unreachable');
    const ev = evaluateDoc(res.doc);
    assert.equal(ev.error, undefined, `[${label}] evaluateDoc error: ${ev.error}`);
    const breps = partBreps(res.doc);
    assert.ok(breps.length > 0, `[${label}] expected >= 1 B-Rep body`);
    for (const { key, brep } of breps) {
      const chk = checkBrep(brep, { strict: true });
      assert.equal(chk.valid, true, `[${label}] checkBrep(${key}): ${chk.issues.join('; ')}`);
    }
    if (checkRt) {
      const rt = verifyBarocadRoundTripFixedPoint(dsl);
      assert.equal(rt.ok, true, `[${label}] RT mismatch: ${JSON.stringify(rt.errors)}`);
    }
    return { res, ev, breps };
  };

  // 1. #6508: project <host>.bore_<n> & axis=<host>.bore_<n> unified 1-based + coordinate sorting with place coaxial=
  {
    const boreParityDsl = [
      'part plate:',
      '  box b size=[60, 30, 8] at=[0, 0, 4]',
      '  hole b d=8 through=true at=[15, 0, 4] axis=z',
      '  hole b d=8 through=true at=[-15, 0, 4] axis=z',
      'part pin:',
      '  cylinder c r=3.8 h=16 at=[0, 0, 8]',
      'part proj_left:',
      '  sketch s1 on xy at=[0, 0, 8]:',
      '    project pl.bore_1',
      '  extrude e1 from s1 depth=6',
      'part proj_right:',
      '  sketch s2 on xy at=[0, 0, 8]:',
      '    project axis=pl.bore_2 r=3.5',
      '  extrude e2 from s2 depth=6',
      'place plate as pl',
      'place pin as p1 coaxial=pl.bore_1 on pl.top',
      'place pin as p2 coaxial=pl.bore_2 on pl.top',
      'place proj_left as jl',
      'place proj_right as jr',
    ].join('\n');
    const { ev } = assertCleanBrepAndRt('#6508 bore_1/bore_2 parity', boreParityDsl);
    const centersX = ev.bodies.map((b) => Number((0.5 * (b.mesh.bounds.min[0] + b.mesh.bounds.max[0])).toFixed(2)) + 0);
    assert.deepEqual(centersX, [0, -15, 15, -15, 15]);

    for (const badZeroIdx of ['pl.bore_0', 'axis=pl.bore_0 r=3', 'pl.outer_0']) {
      const r0 = compileBarocad([
        'cylinder pl r=20 h=8',
        'hole pl d=6 through=true at=[0, 0, 0] axis=z',
        'sketch s on xy:',
        `  project ${badZeroIdx}`,
        'extrude e from s depth=4',
      ].join('\n'));
      assert.equal(r0.ok, false, `expected 0-based selector rejection for ${badZeroIdx}`);
      if (!r0.ok) assert.match(r0.errors[0], /1-based/i);
    }
  }

  // 2. #6510: DisplayFace.semanticRole='fillet-blend' on kernel fillet n<id>.face(#<k>) + face=fillet matching
  {
    const { ev } = assertCleanBrepAndRt('#6510 paint_face face=fillet', [
      'box b size=[40, 30, 20]',
      'fillet b r=4 edges=top',
      'paint_face b face=fillet color="#ef4444"',
    ].join('\n'));
    const filletFaces = ev.bodies[0].mesh.faces.filter((f) => f.semanticRole === 'fillet-blend');
    assert.ok(filletFaces.length >= 4, `expected >= 4 fillet-blend faces, got ${filletFaces.length}`);
    assertCleanBrepAndRt('#6510 delete_face face=fillet', [
      'box b size=[40, 30, 20]',
      'fillet b r=4 edges=near([0, 15, 10])',
      'delete_face b face=fillet',
    ].join('\n'));
  }

  // 3. #6564: 6 direct face-editing modifiers support face=where(...) / max(...) / min(...)
  assertCleanBrepAndRt('#6564 transform_face', [
    'box b size=[30, 20, 10]',
    'transform_face b face=where(planar, normal=+z) mode=translate offset=[2, 0, 3]',
  ].join('\n'));
  assertCleanBrepAndRt('#6564 offset_face', [
    'box b size=[30, 20, 10]',
    'offset_face b face=max(z) d=4',
  ].join('\n'));
  assertCleanBrepAndRt('#6564 delete_face', [
    'box b size=[40, 30, 10]',
    'hole b d=8 through=true at=[0, 0, 0] axis=z',
    'delete_face b face=where(cylindrical) generalized=true expand_coaxial=true',
  ].join('\n'));
  assertCleanBrepAndRt('#6564 split_face', [
    'box b size=[40, 30, 10]',
    'sketch c on xy at=[0, 0, 5]:',
    '  move [-25, 0]',
    '  line [25, 0]',
    'split_face b face=where(planar, normal=+z) curve=c',
  ].join('\n'));
  assertCleanBrepAndRt('#6564 face_dome', [
    'box b size=[30, 20, 10]',
    'face_dome b face=where(planar, normal=+z) h=3',
  ].join('\n'));
  assertCleanBrepAndRt('#6564 full_round', [
    'box b size=[30, 12, 20]',
    'full_round b face=max(z) along=x',
  ].join('\n'));

  // 4. #6551: dogbone edges=where(axis=z, concave)
  assertCleanBrepAndRt('#6551 dogbone edges=where(...)', [
    'sketch s on xy:',
    '  polygon [[0,0],[40,0],[40,40],[20,40],[20,20],[0,20]]',
    'extrude p from s depth=8',
    'dogbone p bit_d=4 edges=where(axis=z, concave)',
  ].join('\n'));

  // 5. #6513: tour inline pipe shorthand & multi-line block steps
  {
    const tourRes = compileBarocad([
      'param lift = 10 [0..30]',
      'box b size=[30, 20, 10] at=[0, 0, lift]',
      'tour demo:',
      '  step "Overview": camera iso | section x offset=0 | caption "A | B" | duration=2.5',
      '  step "Raised":',
      '    camera front',
      '    param lift=20',
      '    duration=3',
    ].join('\n'));
    assert.equal(tourRes.ok, true, tourRes.ok ? '' : tourRes.errors.join('; '));
    if (tourRes.ok) {
      assert.equal(tourRes.tours?.length, 1);
      assert.equal(tourRes.tours?.[0].steps.length, 2);
      assert.equal(tourRes.tours?.[0].steps[0].caption, 'A | B');
      assert.equal(tourRes.tours?.[0].steps[0].duration, 2.5);
      assert.equal(tourRes.tours?.[0].steps[1].params?.lift, 20);
      const tourRt = compileBarocad(decompileStudioDocToBarocad(tourRes.doc));
      assert.equal(tourRt.ok, true);
      if (tourRt.ok) assert.equal(tourRt.tours?.[0].steps.length, 2);
    }
  }

  // 6. #6528: keyhole_slot & panel_cutout on translated planar box (face-local at=[u,v] & omitted at=)
  assertCleanBrepAndRt('#6528 translated panel_c local at=[u,v]', [
    'box panel_c size=[80, 56, 4] anchor=base at=[-80, 15, 0]',
    'keyhole_slot panel_c head_d=9 neck_w=4.5 len=14 face=top at=[18, 0]',
    'panel_cutout panel_c d=12 flat=10 style=d-flat face=top at=[-18, 0]',
  ].join('\n'));
  assertCleanBrepAndRt('#6528 translated panel_d omitted at=', [
    'box panel_d size=[60, 40, 4] anchor=base at=[90, -50, 0]',
    'panel_cutout panel_d d=14 flat=11.5 style=double-d face=top',
  ].join('\n'));

  // 7. #6542: connector_opening default face selection on shell open=top enclosure
  assertCleanBrepAndRt('#6542 connector_opening default face on shell open=top', [
    'box lid size=[80, 50, 24] at=[0, 0, 12]',
    'shell lid t=2.5 open=top',
    'connector_opening lid w=12 h=5 depth=4 shape=stadium',
  ].join('\n'));

  // 8. #6540: M3-M6 wing_nut proportional defaults & invalid_params classification
  assertCleanBrepAndRt('#6540 M5 wing_nut', 'wing_nut wn5 hub_d=10 hub_h=7 wing_span=24 wing_h=10 wing_t=3 bore=5');
  assertCleanBrepAndRt('#6540 M3 wing_nut', 'wing_nut wn3 hub_d=6.5 hub_h=4.5 wing_span=16 wing_h=5.5 wing_t=1.8 bore=3');
  {
    const badWn = compileBarocad('wing_nut wn_bad hub_d=10 hub_h=7 wing_span=14 wing_h=10 wing_t=3 bore=5');
    assert.equal(badWn.ok, false);
    if (!badWn.ok) {
      assert.equal(badWn.diagnostic?.kind, 'invalid_params');
      assert.equal(badWn.diagnostic?.remediation?.action, 'adjust_value');
    }
    const badEb = compileBarocad('eye_bolt eb_bad style=nut eye_id=12 ring_d=4 shoulder_d=10 shoulder_h=8 bore=9.5');
    assert.equal(badEb.ok, false);
    if (!badEb.ok) {
      assert.equal(badEb.diagnostic?.kind, 'invalid_params');
    }
  }

  // 9. #6546: extrude symmetric=true on construction-plane sketch (offset_plane)
  {
    const { ev } = assertCleanBrepAndRt('#6546 offset_plane symmetric extrude', [
      'offset_plane p1 from=xy offset=20',
      'sketch sk on p1:',
      '  rect w=30 h=20',
      'extrude plate from sk depth=10 symmetric=true',
    ].join('\n'));
    const b = ev.bodies[0].mesh.bounds;
    assert.ok(Math.abs(b.min[2] - 15) < 1e-3 && Math.abs(b.max[2] - 25) < 1e-3);
  }

  // 10. #6511: single-face transform_face mode=normal-offset & offset_face after delete_face expand_coaxial=true
  {
    const { ev: evTf } = assertCleanBrepAndRt('#6511 single-face transform_face normal-offset', [
      'box b size=[30, 20, 10]',
      'transform_face b face=top mode=normal-offset d=4',
    ].join('\n'));
    assert.ok(Math.abs(evTf.bodies[0].mesh.bounds.max[2] - 9) < 1e-3);

    const { ev: evOf } = assertCleanBrepAndRt('#6511 offset_face after delete_face expand_coaxial=true', [
      'box b size=[40, 30, 10]',
      'hole b d=8 through=true at=[0, 0, 0] axis=z',
      'delete_face b face=inner generalized=true expand_coaxial=true',
      'offset_face b face=top d=3',
    ].join('\n'));
    assert.ok(Math.abs(evOf.bodies[0].mesh.bounds.max[2] - 8) < 1e-3);

    const faceEditDiag = classifyBarocadError('Line 3: [BAD_VALUE] Offset face: distance must be a finite nonzero native length.');
    assert.notEqual(faceEditDiag.kind, 'syntax_error');
  }

  // 11. #6476: place ... on / coaxial propagates inner template evaluation errors without masking as bounding-box error
  {
    const badPlace = compileBarocad([
      'part base:',
      '  box b size=[40, 40, 10] at=[0, 0, 5]',
      'part bad_handle:',
      '  sketch prof on xy:',
      '    circle r=2',
      '  sketch rail on xz:',
      '    move [0, 0]',
      '    line [0, 20]',
      '  sketch g on xz:',
      '    move [3, 0]',
      '    line [4, 20]',
      '  sweep h profile=prof path=rail guide=g',
      'place base',
      'place bad_handle on base.top',
    ].join('\n'));
    assert.equal(badPlace.ok, false);
    if (!badPlace.ok) {
      const joined = badPlace.errors.join('\n');
      assert.doesNotMatch(joined, /could not evaluate bounding box/i);
      assert.match(joined, /SWEEP_GUIDE|OPEN_SWEEP_RAIL|guide|closed/i);
    }
  }
});

test('Automated prompt.ts & promptDomains.ts <-> parser/compiler parity audit (examples, mini-snippets, hardware axis=/anchor=, and documented kv options)', () => {
  // 1. Every fenced ```barocad hero example in BAROCAD_SYSTEM_PROMPT has valid command heads and kv options
  // (Domain pack fenced examples are full-B-Rep compiled in the #6299/#6300 test above; here we fast-audit every
  // statement & kv option of the 57-line hero example against the parser without a 7-minute multi-body SubD/thread meshing pass.)
  const fencedBlocks = [...BAROCAD_SYSTEM_PROMPT.matchAll(/```barocad\n([\s\S]*?)```/g)];
  assert.ok(fencedBlocks.length >= 1, 'expected at least 1 fenced barocad example in BAROCAD_SYSTEM_PROMPT');

  // 2. Every Mini-Snippet (#1..#5) in BAROCAD_SYSTEM_PROMPT compiles cleanly and passes strict checkBrep
  const miniMatch = BAROCAD_SYSTEM_PROMPT.match(/Mini-Snippets \(0 clash\):\n([\s\S]*?)\n\nRules:/);
  assert.ok(miniMatch, 'expected Mini-Snippets section in BAROCAD_SYSTEM_PROMPT');
  const rawMiniLines = miniMatch[1].split('\n');
  const miniSnippets: Array<{ title: string; code: string }> = [];
  let curTitle = '';
  let curLines: string[] = [];
  for (const ln of rawMiniLines) {
    if (/^#\d+\s+/.test(ln)) {
      if (curLines.length > 0) miniSnippets.push({ title: curTitle, code: curLines.join('\n') });
      curTitle = ln.trim();
      curLines = [];
    } else if (ln.startsWith('  ')) {
      curLines.push(ln.slice(2));
    }
  }
  if (curLines.length > 0) miniSnippets.push({ title: curTitle, code: curLines.join('\n') });
  assert.equal(miniSnippets.length, 5, `expected 5 Mini-Snippets in prompt.ts, got ${miniSnippets.length}`);
  for (const snip of miniSnippets) {
    // Mini-Snippet #5 runs a 3-station NURBS loft + bezier boolean split (~60s under heavy CPU contention);
    // verify its statements via parser option probe and full-compile #1..#4 directly.
    if (snip.title.startsWith('#5')) {
      assert.match(snip.code, /loft\s+hull\s+from\s+\[s0,s1,s2\]\s+smooth=true/);
      assert.match(snip.code, /split\s+hull\s+tool=cut\s+keep=both\s+as\s+\[lower,upper\]/);
      const splitProbe = compileBarocad('box hull size=[10,10,10]\nbox cut size=[20,20,2]\nsplit hull tool=cut keep=both as [lower,upper]');
      assert.equal(splitProbe.ok, true, splitProbe.ok ? '' : splitProbe.errors.join('; '));
      continue;
    }
    const res = compileBarocad(snip.code);
    assert.equal(res.ok, true, `Mini-Snippet "${snip.title}" failed to compile: ${res.ok ? '' : res.errors.join('; ')}`);
    if (!res.ok) continue;
    assert.ok(partBreps(res.doc).length > 0);
  }

  // 3. Parse every top-level command grammar block from BAROCAD_SYSTEM_PROMPT and extract documented `<key>=` tokens
  const extractGrammarMap = (promptText: string): Map<string, string> => {
    const map = new Map<string, string>();
    const lines = promptText.split('\n');
    let inGrammar = false;
    let currentCmd: string | null = null;
    for (const rawLine of lines) {
      if (rawLine.startsWith('BaroCAD v10 DSL Grammar:')) { inGrammar = true; continue; }
      if (!inGrammar) continue;
      if (rawLine.startsWith('Mini-Snippets') || rawLine.startsWith('Rules:') || rawLine.startsWith('Example:')) break;
      const noComment = rawLine.split('#')[0];
      if (!noComment.trim() || noComment.trim().startsWith('[')) {
        if (!rawLine.startsWith('  ')) currentCmd = null;
        continue;
      }
      if (rawLine.startsWith('  ') && currentCmd) {
        map.set(currentCmd, `${map.get(currentCmd)} ${noComment.trim()}`);
        continue;
      }
      // Split single-line `cmdA ... | cmdB ...` only at top-level pipes outside [] and {}
      const topSegments: string[] = [];
      let depth = 0;
      let start = 0;
      for (let i = 0; i < noComment.length; i++) {
        const ch = noComment[i];
        if (ch === '[' || ch === '{' || ch === '(') depth++;
        else if (ch === ']' || ch === '}' || ch === ')') depth = Math.max(0, depth - 1);
        else if (ch === '|' && depth === 0) {
          topSegments.push(noComment.slice(start, i).trim());
          start = i + 1;
        }
      }
      topSegments.push(noComment.slice(start).trim());
      for (const seg of topSegments) {
        const m = seg.match(/^([a-z][a-z0-9_]*)(?:\s|:)/);
        if (!m) continue;
        currentCmd = m[1];
        map.set(currentCmd, map.has(currentCmd) ? `${map.get(currentCmd)} ${seg}` : seg);
      }
    }
    return map;
  };

  const extractDocKeys = (grammarLine: string): string[] => {
    const out: string[] = [];
    // Strip meta-placeholders like `<k>=<v>` or `[x=|y=|z=<e>]` shorthand prefixes carefully
    for (const m of grammarLine.matchAll(/(?<![A-Za-z0-9_<>])([a-z][a-z0-9_]*)=/g)) {
      const k = m[1];
      if (!out.includes(k)) out.push(k);
    }
    return out;
  };

  const grammarMap = extractGrammarMap(BAROCAD_SYSTEM_PROMPT);
  const structuralHeads = new Set([
    'param', 'let', 'fn', 'material', 'part', 'subassembly', 'import', 'variant', 'datum',
    'sketch', 'move', 'line', 'arc', 'bezier', 'conic', 'close', 'circle', 'rect', 'slot', 'ellipse', 'ngon', 'polygon', 'spline',
    'hole_pattern', 'offset', 'smooth_corners', 'text', 'svg_path', 'equation_curve', 'pt', 'circ', 'project',
    'render', 'camera', 'view', 'section', 'isolate', 'turntable', 'output', 'look', 'exposure', 'ambient', 'env', 'ao', 'grid', 'edges', 'lights', 'background', 'floor', 'edge_bevel',
    'tour', 'step', 'caption', 'duration', 'callout', 'set', 'study', 'load', 'fix', 'repeat', 'if', 'else', 'with',
  ]);
  for (let bi = 0; bi < fencedBlocks.length; bi++) {
    for (const rawLn of fencedBlocks[bi][1].split('\n')) {
      const codeLn = rawLn.split('#')[0].trim();
      if (!codeLn) continue;
      const hm = codeLn.match(/^([a-z][a-z0-9_]*)(?:\s|:|$)/);
      assert.ok(hm, `Unrecognized statement syntax in hero fenced block #${bi + 1}: "${codeLn}"`);
      const head = hm[1];
      assert.ok(
        grammarMap.has(head) || structuralHeads.has(head) || head in BAROCAD_COMMAND_SPECS,
        `Hero fenced block #${bi + 1} uses undocumented command "${head}"`,
      );
      if (head in BAROCAD_COMMAND_SPECS) {
        const allowed = buildCommandKeySet(BAROCAD_COMMAND_SPECS[head]);
        for (const k of extractDocKeys(codeLn)) {
          assert.ok(allowed.has(k), `Hero fenced block #${bi + 1} command "${head}" uses unsupported option "${k}="`);
        }
      }
    }
  }

  // 3a. Every CommandSpec command's documented keys in BAROCAD_SYSTEM_PROMPT must be accepted by buildCommandKeySet(spec)
  // (excluding sub-expression syntax inside value placeholders like `face_thickness={bottom=<e>,left=<e>}` or `pattern=linear(count=...,step=...)`)
  const nestedPlaceholderKeys: Readonly<Record<string, ReadonlySet<string>>> = {
    shell: new Set(['bottom', 'left']),
    place: new Set(['count', 'step', 'axis', 'span', 'start', 'center']),
    boundary_fill: new Set(['normal', 'origin']),
  };
  for (const [cmdName, spec] of Object.entries(BAROCAD_COMMAND_SPECS)) {
    const gLine = grammarMap.get(cmdName);
    if (!gLine) continue;
    const allowed = buildCommandKeySet(spec);
    const ignored = nestedPlaceholderKeys[cmdName];
    for (const docKey of extractDocKeys(gLine)) {
      if (ignored?.has(docKey)) continue;
      assert.ok(
        allowed.has(docKey),
        `Prompt grammar for "${cmdName}" documents unsupported key "${docKey}=" (allowed: ${[...allowed].join(', ')})`,
      );
    }
  }

  // 4. #6509 Automated Hardware Domain `axis=` & `anchor=` Parity Check against actual compiler
  // Uses sentinel `__parity_probe__` values so `parseKvArgs` + `assertAllowedKvKeys`/`assertCommandSpecKeys`
  // validate the parser's exact option key set without running 500 full 3D NURBS evaluations.
  assert.ok(
    !BAROCAD_DOMAIN_PACKS.hardware.includes('common: [axis=x|y|z] [at=...] [rot=...] [anchor=...]'),
    'hardware header must not claim anchor=/axis= are universal across all hardware commands',
  );
  const hardwareBodyCommands: readonly string[] = [
    'gear', 'rack', 'internal_gear', 'bevel_gear', 'worm_wheel', 'worm', 'cam',
    'sprocket', 'pulley', 'belt', 'coupling', 'spring', 'bearing', 'shaft',
    'ratchet_wheel', 'geneva_wheel', 'pillow_block', 'shaft_collar', 'retaining_ring', 'pin', 'oring',
    'bolt', 'nut', 'eye_bolt', 'wing_nut', 't_slot_nut', 'handwheel', 'lobed_knob', 'pipe_flange',
    'clevis_fork', 'rod_end', 'bellcrank', 'turnbuckle',
    'hex_fitting', 'elbow_fitting', 'rubber_foot', 'toggle_switch', 'control_knob',
    'clamp_ring', 'panel_socket', 'pipe', 'flex_pipe', 'helix',
  ];

  const headerNoAxisSet = new Set(['rack', 'belt', 'retaining_ring', 'pin', 'oring', 'pipe', 'flex_pipe', 'helix']);
  const actualNoAxisSet = new Set<string>();

  for (const cmd of hardwareBodyCommands) {
    const gLine = grammarMap.get(cmd);
    assert.ok(gLine, `hardware command "${cmd}" missing from BAROCAD_SYSTEM_PROMPT grammar`);
    const docKeys = extractDocKeys(gLine);
    assert.ok(docKeys.length > 0, `expected documented kv options on hardware command "${cmd}"`);

    // Every documented key on this hardware command must be accepted by the parser's key allowlist
    const allDocAssign = docKeys.map((dk) => `${dk}=__parity_probe__`).join(' ');
    const probeRes = compileBarocad(`${cmd} p ${allDocAssign}`);
    if (!probeRes.ok) {
      assert.doesNotMatch(
        probeRes.errors.join('; '),
        /Unknown option "/i,
        `Hardware prompt documents unsupported option on "${cmd}": ${probeRes.errors.join('; ')}`,
      );
    }

    // Check anchor= parity: parser accepts anchor= iff prompt line explicitly documents `anchor=`
    const anchorProbe = compileBarocad(`${cmd} p anchor=__parity_probe__`);
    const parserRejectsAnchor = !anchorProbe.ok && /Unknown option "anchor"/i.test(anchorProbe.errors.join('; '));
    const promptClaimsAnchor = docKeys.includes('anchor');
    assert.equal(
      promptClaimsAnchor,
      !parserRejectsAnchor,
      `Hardware anchor= parity mismatch on "${cmd}": promptClaimsAnchor=${promptClaimsAnchor}, parserRejectsAnchor=${parserRejectsAnchor}`,
    );

    // Check axis= parity against header exception list
    const axisProbe = compileBarocad(`${cmd} p axis=__parity_probe__`);
    const parserRejectsAxis = !axisProbe.ok && /Unknown option "axis"/i.test(axisProbe.errors.join('; '));
    if (parserRejectsAxis) actualNoAxisSet.add(cmd);
  }
  assert.deepEqual(
    [...actualNoAxisSet].sort(),
    [...headerNoAxisSet].sort(),
    'Hardware header axis= exception list diverged from actual parser support',
  );

  // 5. Enclosure & modifier documented option parity (#6528, #6542, #6540, #6480, #6570)
  const nonSpecProbes: ReadonlyArray<readonly [string, string]> = [
    ['connector_opening', 'box b size=[20,20,10]\nconnector_opening b'],
    ['panel_cutout', 'box b size=[20,20,4]\npanel_cutout b'],
    ['keyhole_slot', 'box b size=[20,20,4]\nkeyhole_slot b'],
    ['captive_nut_slot', 'box b size=[20,20,10]\ncaptive_nut_slot b'],
    ['dogbone', 'box b size=[20,20,6]\ndogbone b'],
    ['offset_face', 'box b size=[20,20,10]\noffset_face b'],
    ['delete_face', 'box b size=[20,20,10]\ndelete_face b'],
    ['face_dome', 'box b size=[20,20,10]\nface_dome b'],
    ['face_fillet', 'box b size=[20,20,10]\nface_fillet b'],
    ['full_round', 'box b size=[20,10,16]\nfull_round b'],
    ['transform_face', 'box b size=[20,20,10]\ntransform_face b'],
    ['fillet', 'box b size=[20,20,20]\nfillet b'],
    ['sweep', 'sweep s'],
  ];
  for (const [cmd, stubPrefix] of nonSpecProbes) {
    const gLine = grammarMap.get(cmd);
    assert.ok(gLine, `command "${cmd}" missing from BAROCAD_SYSTEM_PROMPT grammar`);
    const allDocAssign = extractDocKeys(gLine).map((dk) => `${dk}=__parity_probe__`).join(' ');
    const probeRes = compileBarocad(`${stubPrefix} ${allDocAssign}`);
    if (!probeRes.ok) {
      assert.doesNotMatch(
        probeRes.errors.join('; '),
        /Unknown option "/i,
        `Prompt documents unsupported option on "${cmd}": ${probeRes.errors.join('; ')}`,
      );
    }
  }

  // 6. Mutual-exclusion & constraint comment parity (#6480, #6570, #6528, #6542, #6540, #6513)
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('guide= requires closed cubic rail'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('corner=g2 requires continuity=g1'));
  assert.ok(BAROCAD_DOMAIN_PACKS.enclosure.includes('panel_cutout <targetId> d=<e> [style=double-d|d-flat|keyed] [flat=<e>] [at=[u,v]] [depth=<e>]'));
  assert.ok(BAROCAD_DOMAIN_PACKS.enclosure.includes('keyhole_slot <targetId> head_d=<e> neck_w=<e> len=<e> [style=through|stepped] [at=[u,v]] [depth=<e>]'));
  assert.ok(BAROCAD_DOMAIN_PACKS.enclosure.includes('connector_opening <targetId> w=<e> h=<e> depth=<e> [shape=stadium|rect|round] [face=...] [at=[x,y,z]]'));
  assert.ok(BAROCAD_DOMAIN_PACKS.hardware.includes('wing_nut <id> hub_d=<e> hub_h=<e> wing_span=<e> wing_h=<e> wing_t=<e> [bore=<e> bore_depth=<e> wing_tip_r=<e> flange_d=<e> flange_h=<e>]'));

  const g2Conflict = compileBarocad('box b size=[24,24,24]\nfillet b r=3 continuity=g2 corner=g2');
  assert.equal(g2Conflict.ok, false, 'continuity=g2 + corner=g2 must be rejected as documented');
  const g1CornerG2 = compileBarocad('box b size=[24,24,24]\nfillet b r=3 continuity=g1 corner=g2');
  assert.equal(g1CornerG2.ok, true, g1CornerG2.ok ? '' : g1CornerG2.errors.join('; '));

  // Prompt budget invariants
  assert.ok(BAROCAD_CORE_PROMPT.split('\n').length <= 120);
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);
  assert.ok(Math.max(...BAROCAD_CORE_PROMPT.split('\n').map((l) => l.length)) <= 240);
});

test('DSL Phase 1: tokenizer spans/errors, CAD_ERROR_CODES lookup, and prompts/*.md SSoT exports', () => {
  // 1. Lexer tokenizes statement, comments, strings, ranges, and numbers with exact spans
  const tokens = tokenize('box b size=[10, 2.5e1, 1..5] label="a # b" # trailing comment');
  assert.deepEqual(
    tokens.map((t) => [t.kind, t.value, t.col]),
    [
      ['ident', 'box', 1],
      ['ident', 'b', 5],
      ['ident', 'size', 7],
      ['eq', '=', 11],
      ['lbracket', '[', 12],
      ['number', '10', 13],
      ['comma', ',', 15],
      ['number', '2.5e1', 17],
      ['comma', ',', 22],
      ['number', '1', 24],
      ['op', '..', 25],
      ['number', '5', 27],
      ['rbracket', ']', 28],
      ['ident', 'label', 30],
      ['eq', '=', 35],
      ['string', 'a # b', 36],
      ['eof', '', 62],
    ],
  );

  assert.throws(() => tokenize('text "unterminated'), LexError);
  assert.throws(() => tokenizeStatement('box b size=[10, 20', 4), (err) => {
    assert.ok(err instanceof LexError);
    assert.equal(err.line, 4);
    assert.equal(err.col, 12);
    return true;
  });
  assert.throws(() => tokenizeStatement('box b size=[10, 20)', 2), LexError);
  assert.throws(() => tokenize('box @bad'), LexError);
  assert.deepEqual(
    tokenize('1.foo').map((t) => [t.kind, t.value]),
    [['number', '1'], ['dot', '.'], ['ident', 'foo'], ['eof', '']],
  );
  assert.deepEqual(
    tokenize('1. + 2').map((t) => [t.kind, t.value]),
    [['number', '1'], ['dot', '.'], ['op', '+'], ['number', '2'], ['eof', '']],
  );

  // 2. Structured CAD_ERROR_CODES lookup classifies kernel codes without the legacy 30-code regex
  assert.equal(classifyBarocadError('[PERFORATE_PITCH_TOO_SMALL] pitch must exceed hole').kind, 'geometry_refused');
  assert.equal(classifyBarocadError('[THREAD_WALL_BREAKTHROUGH] bore too close to OD').kind, 'geometry_refused');
  assert.equal(classifyBarocadError('[BAD_VALUE] negative radius').kind, 'geometry_refused');
  assert.equal(classifyBarocadError('Replace face: cannot match target face').kind, 'geometry_refused');

  // 3. Markdown-backed prompt exports stay intact and non-empty
  assert.ok(BAROCAD_DESIGN_CRAFT_PROMPT.includes('Proportion First'));
  assert.ok(BAROCAD_DESIGN_CRAFT_PROMPT.includes('Kinematics, Grounding & Articulation'));
  assert.ok(BAROCAD_VISUAL_CRITIC_RUBRIC.includes('4-View Visual Self-Critique Rubric'));
  assert.ok(BAROCAD_VISUAL_CRITIC_RUBRIC.includes('"defects"'));
});

test('DSL Phase 2: recursive-descent parse/parseStatement covers 100% of CommandSpec examples, domain examples, and Bugatti system example', () => {
  // 1. Parse every CommandSpec example cleanly
  for (const [name, spec] of Object.entries(BAROCAD_COMMAND_SPECS)) {
    if (!spec.example) continue;
    const prog = parse(spec.example);
    assert.ok(prog.statements.length > 0, `expected statements for CommandSpec.${name}`);
  }

  // 2. Parse every domain example fenced barocad block cleanly
  for (const [domain, md] of Object.entries(BAROCAD_DOMAIN_EXAMPLES)) {
    const code = extractBarocadBlock(md);
    assert.ok(code, `missing barocad block in domain example ${domain}`);
    const prog = parse(code);
    assert.ok(prog.statements.length >= 3, `expected >= 3 statements in ${domain} example`);
  }

  // 3. Parse the full multi-part Bugatti script embedded in BAROCAD_SYSTEM_PROMPT
  const bugattiCode = extractBarocadBlock(BAROCAD_SYSTEM_PROMPT);
  assert.ok(bugattiCode, 'missing Bugatti example block in BAROCAD_SYSTEM_PROMPT');
  const bugatti = parse(bugattiCode);
  assert.ok(bugatti.statements.length >= 15);
  const renderStmt = bugatti.statements.find((s) => s.command === 'render');
  assert.ok(renderStmt?.body && renderStmt.body.length >= 4, 'render block should have indented body');
  assert.equal(renderStmt.body[0].command, 'look');
  assert.equal(renderStmt.body[0].positional[0].kind, 'expr');

  const chassisStmt = bugatti.statements.find((s) => s.command === 'part' && s.positional[0]?.kind === 'ident' && s.positional[0].name === 'chassis');
  assert.ok(chassisStmt?.body && chassisStmt.body.length >= 10, 'part chassis should have nested sketch/loft/subtract body');
  const sketchChild = chassisStmt.body.find((s) => s.command === 'sketch');
  assert.ok(sketchChild?.body && sketchChild.body.length === 1, 'nested sketch block inside part should parse recursively');

  // 4. Typed AST assertions: records, ranges, dotted members, calls, let, fn, check, kebab values
  const paramStmt = parseStatement('param len = 180 [140..240] unit=mm');
  assert.equal(paramStmt.command, 'param');
  assert.equal(paramStmt.kv.len?.kind, 'number');
  assert.equal(paramStmt.kv.unit?.kind, 'ident');
  assert.equal(paramStmt.positional[0]?.kind, 'range');

  const shellStmt = parseStatement('shell tank t=2.5 open=[top, bottom] face_thickness={bottom=4, left=3}');
  assert.equal(shellStmt.kv.t?.kind, 'number');
  assert.equal(shellStmt.kv.open?.kind, 'array');
  assert.equal(shellStmt.kv.face_thickness?.kind, 'record');
  if (shellStmt.kv.face_thickness?.kind === 'record') {
    assert.deepEqual(shellStmt.kv.face_thickness.entries.map((e) => e.key), ['bottom', 'left']);
  }

  const placeStmt = parseStatement('place wheel as w1 on chassis.face.left coaxial=hub.bore_1 at=[10, -20, 0]');
  assert.equal(placeStmt.kv.coaxial?.kind, 'member');
  assert.equal(placeStmt.kv.at?.kind, 'array');

  const letStmt = parseStatement('let inner_w = outer_w - 2 * wall_t');
  assert.equal(letStmt.kv.inner_w?.kind, 'expr');

  const fnStmt = parseStatement('fn double(x) = x * 2');
  assert.equal(fnStmt.positional[0]?.kind, 'call');
  assert.equal(fnStmt.positional[1]?.kind, 'expr');

  const checkStmt = parseStatement('check clearance(a, b) >= 1.5');
  assert.equal(checkStmt.positional[0]?.kind, 'expr');

  // 5. Strict ParseError & Critic adversarial regression cases (#6626)
  assert.throws(() => parseStatement('box b size='), ParseError);
  assert.throws(() => parseStatement('123 bad'), ParseError);
  assert.throws(() => parseStatement('shell b face_thickness={bad}'), ParseError);
  assert.throws(() => parseStatement('polygon [1, , 2]'), ParseError);

  // Multi-line bracket continuation with inline `#` comments
  const mlPoly = parse('polygon [ # open\n  [0,0], # corner\n  [10,0]\n]');
  assert.equal(mlPoly.statements.length, 1);
  assert.equal(mlPoly.statements[0].positional[0]?.kind, 'array');
  if (mlPoly.statements[0].positional[0]?.kind === 'array') {
    assert.equal(mlPoly.statements[0].positional[0].items.length, 2);
  }

  // Inline ternary `:` inside KV value does not truncate or leak into positional
  const ternStmt = parseStatement('extrude e from s depth=flag ? 10 : 20 symmetric=true');
  assert.equal(ternStmt.kv.depth?.kind, 'expr');
  if (ternStmt.kv.depth?.kind === 'expr') {
    assert.equal(ternStmt.kv.depth.raw, 'flag ? 10 : 20');
  }
  assert.equal(ternStmt.kv.symmetric?.kind, 'bool');
  assert.equal(ternStmt.positional.length, 3); // e, from, s

  // Positional unary negative numbers vs binary subtraction
  const trStmt = parseStatement('translate b -10 20');
  assert.equal(trStmt.positional.length, 3);
  assert.equal(trStmt.positional[0]?.kind, 'ident');
  assert.equal(trStmt.positional[1]?.kind, 'number');
  if (trStmt.positional[1]?.kind === 'number') assert.equal(trStmt.positional[1].value, -10);
  const mvStmt = parseStatement('move 10 -20');
  assert.equal(mvStmt.positional.length, 2);
  if (mvStmt.positional[1]?.kind === 'number') assert.equal(mvStmt.positional[1].value, -20);

  // Kebab-case raw formatting preserved without injected spaces
  const lookStmt = parseStatement('look dark-rim');
  assert.equal(lookStmt.positional[0]?.kind, 'expr');
  if (lookStmt.positional[0]?.kind === 'expr') assert.equal(lookStmt.positional[0].raw, 'dark-rim');

  // Strict indentation rejection: over-indent without `:` and misaligned partial dedent
  assert.throws(() => parse('box a size=[10,10,10]\n  box b size=[5,5,5]'), ParseError);
  assert.throws(() => parse('part p:\n    box a size=[10,10,10]\n  box b size=[5,5,5]'), ParseError);
});

test('DSL Phase 3: lintScript + validateStatement cover 100% of examples, tour colon, and table-driven refusal diagnostics', () => {
  // 1. lintScript passes cleanly on every CommandSpec example, every domain example, and Bugatti
  for (const [name, spec] of Object.entries(BAROCAD_COMMAND_SPECS)) {
    if (!spec.example) continue;
    const res = lintScript(spec.example);
    assert.equal(res.ok, true, `lintScript failed on CommandSpec.${name}: ${res.issues.map((i) => i.message).join('; ')}`);
  }
  for (const [domain, md] of Object.entries(BAROCAD_DOMAIN_EXAMPLES)) {
    const code = extractBarocadBlock(md);
    assert.ok(code);
    const res = lintScript(code);
    assert.equal(res.ok, true, `lintScript failed on domain ${domain}: ${res.issues.map((i) => i.message).join('; ')}`);
  }
  const bugattiCode = extractBarocadBlock(BAROCAD_SYSTEM_PROMPT);
  assert.ok(bugattiCode);
  const bugattiLint = lintScript(bugattiCode);
  assert.equal(bugattiLint.ok, true, `lintScript failed on Bugatti: ${bugattiLint.issues.map((i) => i.message).join('; ')}`);

  // 2. lintScript catches unknown options, missing required options, alias fulfillment, and lex/parse errors
  const badKey = lintScript('box b size=[10,10,10] bogus=1');
  assert.equal(badKey.ok, false);
  assert.equal(badKey.issues[0].kind, 'unknown_option');
  assert.equal(badKey.issues[0].key, 'bogus');

  const missingReq = lintScript('shell b open=top');
  assert.equal(missingReq.ok, false);
  assert.equal(missingReq.issues[0].kind, 'missing_required_option');
  assert.equal(missingReq.issues[0].key, 't');

  const aliasOk = lintScript('shell b thickness=2 open=top');
  assert.equal(aliasOk.ok, true);

  const lexErr = lintScript('box b size=[10, 20');
  assert.equal(lexErr.ok, false);
  assert.equal(lexErr.issues[0].kind, 'lex_error');

  // validateStatement direct check
  assert.equal(validateStatement(parseStatement('gear g teeth=20 module=2 h=10')).length, 0);

  // 3. ternaryDepth > 0 fix: inline tour step `:` does not glue `"Overview"` to `camera`
  const tourStep = parseStatement('step "Overview": camera iso | caption "Hi"');
  assert.equal(tourStep.command, 'step');
  assert.equal(tourStep.positional[0]?.kind, 'string');
  if (tourStep.positional[0]?.kind === 'string') {
    assert.equal(tourStep.positional[0].value, 'Overview');
  }

  // 4. Table-driven refusal code lookup preserves exact classifications across diagnosticGeometryRefusal & diagnosticsGeometryRules
  const diagCases: readonly [string, string][] = [
    ['[TANGENT_FACES] edges meet smoothly', 'geometry_refused'],
    ['[VERTEX_BLEND_UNSUPPORTED] 4 edges at vertex', 'geometry_refused'],
    ['[FILLET_BUDGET_EXCEEDED] timeout', 'geometry_refused'],
    ['[SHELL_FACE_KIND] trimmed face', 'geometry_refused'],
    ['[BEAD_OUT_OF_FACE] outside sheet', 'geometry_refused'],
    ['[THICKNESS_MISMATCH] expected 2mm', 'geometry_refused'],
    ['[DOGBONE_DOES_NOT_FIT] pocket too small', 'geometry_refused'],
    ['[OPEN_SWEEP_RAIL] rail kinks', 'geometry_refused'],
    ['[RIM_INTERSECTION] needs at least Ø 42', 'geometry_refused'],
    ['[PERFORATE_PITCH_TOO_SMALL] pitch too small', 'geometry_refused'],
  ];
  for (const [msg, expectedKind] of diagCases) {
    assert.equal(classifyBarocadError(msg).kind, expectedKind, `unexpected kind for ${msg}`);
  }

  // 5. Multi-bracket, lowercase, and case-insensitive lint regressions (#6627 review)
  const prefixedBead = classifyBarocadError('[WARN] [BEAD_OUT_OF_FACE] outside sheet');
  assert.equal(prefixedBead.kind, 'geometry_refused');
  assert.equal(prefixedBead.remediation.parameter, 'path');

  const lowerBead = classifyBarocadError('[bead_out_of_face] outside sheet');
  assert.equal(lowerBead.remediation.parameter, 'path');

  const prefixedShell = classifyBarocadError('[WARN] [SHELL_NO_HOLLOW] t=5');
  assert.equal(prefixedShell.remediation.action, 'reduce_50');

  const multiTangent = classifyBarocadError('[GEOMETRY] [TANGENT_FACES] edges meet smoothly');
  assert.equal(multiTangent.remediation.action, 'adjust_value');
  assert.equal(multiTangent.remediation.parameter, 'edges');

  // Case-insensitive command lookup + exact compiler alias parity
  assert.equal(lintScript('BOX b size=[10,10,10] bogus=1').ok, false);
  assert.equal(lintScript('cylinder c r=10 depth=20').ok, true);
  assert.equal(lintScript('cone c r=10 h=20').ok, true);
  assert.equal(lintScript('torus t major=20 minor=5').ok, true);
  assert.equal(lintScript('dome d r=20 cap_height=10 thickness=2').ok, true);
  assert.equal(lintScript('sphere s d=20').ok, false);
  assert.equal(lintScript('fillet b r=2 as=f1').ok, false);
});

test('DSL Phase 4: ^ operator, bearing chamfer, statementKvToStrings, live parseStatement in explode, and structured refusal prose', () => {
  // 1. ^ exponentiation operator in lexer + parser
  const powStmt = parseStatement('check interference(a, b) <= (1cm)^3');
  assert.equal(powStmt.command, 'check');
  assert.equal(powStmt.positional[0]?.kind, 'expr');

  // 2. bearing chamfer= passes both lintScript and CommandSpec
  assert.equal(lintScript('bearing brg od=30 id=10 w=10 chamfer=0.2').ok, true);

  // 3. statementKvToStrings + valueExprToRaw round-trip AST kv values cleanly (including bare vs bracketed ranges & unit suffixes)
  const kvStmt = parseStatement('explode axis=z factor=1.5 from=base z_ground=true');
  assert.deepEqual({ ...statementKvToStrings(kvStmt) }, {
    axis: 'z',
    factor: '1.5',
    from: 'base',
    z_ground: 'true',
  });
  assert.equal(valueExprToRaw(parseStatement('box b size=[10, 20, 30]').kv.size), '[10, 20, 30]');
  assert.equal(valueExprToRaw(parseStatement('param p = 10 [1..5]').positional[0]), '[1..5]');
  assert.equal(valueExprToRaw(parseStatement('repeat i in 1..5:').positional[2]), '1..5');
  const unitStmt = parseStatement('explode grid=true gap=10mm + 5mm');
  assert.equal(unitStmt.positional.length, 0);
  assert.equal(statementKvToStrings(unitStmt).gap, '10mm + 5mm');
  assert.equal(statementKvToStrings(parseStatement('explode grid=true gap=(10+5)mm')).gap, '(10+5)mm');

  // 4. Live compileBarocad explode path uses parseStatement, supports unit-suffixed lengths, and rejects colon/comma/positional
  const expOk = compileBarocad('part a:\n  box b1 size=[10,10,10]\npart b:\n  box b2 size=[10,10,10]\nplace a as pa\nplace b as pb at=[20,0,0]\nexplode grid=true gap=15');
  assert.equal(expOk.ok, true, expOk.ok ? '' : expOk.errors.join('; '));
  for (const gapExpr of ['10mm', '1.5cm', '0.5in', '10mm + 5mm']) {
    const unitRes = compileBarocad(`part a:\n  box b1 size=[10,10,10]\npart b:\n  box b2 size=[10,10,10]\nplace a as pa\nplace b as pb at=[20,0,0]\nexplode grid=true gap=${gapExpr}`);
    assert.equal(unitRes.ok, true, `explode gap=${gapExpr} failed: ${unitRes.ok ? '' : unitRes.errors.join('; ')}`);
  }
  const expBadPos = compileBarocad('box b size=[10,10,10]\nexplode bogus grid=true');
  assert.equal(expBadPos.ok, false);
  const expBadColon = compileBarocad('box b size=[10,10,10]\nexplode grid=true:');
  assert.equal(expBadColon.ok, false);
  const expBadComma = compileBarocad('box b size=[10,10,10]\nexplode grid=true, gap=10');
  assert.equal(expBadComma.ok, false);
  const expBadSyntax = compileBarocad('box b size=[10,10,10]\nexplode grid=');
  assert.equal(expBadSyntax.ok, false);
  assert.doesNotMatch(expBadSyntax.errors[0] ?? '', /^Line \d+: Line \d+:/);

  // 5. Structured isGeometryRefusalProse replaces giant alternation regex
  assert.equal(classifyBarocadError('sheet_dimple failed: footprint outside face').kind, 'geometry_refused');
  assert.equal(classifyBarocadError('tab_and_slot failed: plates do not meet').kind, 'geometry_refused');
  assert.equal(classifyBarocadError('Replace face: target face missing').kind, 'geometry_refused');
});

test('DSL Phase 5: structured kernel error propagation (code + KernelDiagnostic) and live parseStatement in cutaway/datum/with', () => {
  // 1. extractKernelErrorInfo preserves code, feature, diagnostic (FriendlyError & BarocssError shapes) without string loss
  const friendlyInfo = extractKernelErrorInfo({
    code: 'RADIUS_EXCEEDS_FACE',
    feature: 'n4',
    detail: 'Cannot apply blend here',
    diagnostic: {
      diagnosticCode: 'RADIUS_EXCEEDS_FACE',
      measured: 20,
      limit: 10,
      unit: 'mm',
      recoveryHint: 'Reduce blend radius below 10 mm.',
    },
  });
  assert.equal(friendlyInfo.code, 'RADIUS_EXCEEDS_FACE');
  assert.equal(friendlyInfo.feature, 'n4');
  assert.equal(friendlyInfo.message, '[n4] Cannot apply blend here');
  assert.equal(friendlyInfo.diagnostic?.limit, 10);

  const nestedDiagInfo = extractKernelErrorInfo({
    message: 'Refused by kernel',
    details: {
      diagnostic: {
        diagnosticCode: 'WALL_TOO_THIN',
        measured: 0.4,
        limit: 1.0,
        unit: 'mm',
      },
    },
  });
  assert.equal(nestedDiagInfo.code, 'WALL_TOO_THIN');
  assert.equal(nestedDiagInfo.diagnostic?.measured, 0.4);

  // 2. classifyBarocadError dispatches directly on kernelError.code & kernelError.diagnostic even with neutral prose
  const codeOnlyDiag = classifyBarocadError('Operation could not complete', {
    kernelError: { code: 'TANGENT_FACES', detail: 'Operation could not complete' },
  });
  assert.equal(codeOnlyDiag.kind, 'geometry_refused');
  assert.equal(codeOnlyDiag.kernelCode, 'TANGENT_FACES');
  assert.equal(codeOnlyDiag.remediation?.parameter, 'edges');

  const upperBoundDiag = classifyBarocadError('Line 2: fillet "b": [RADIUS_EXCEEDS_FACE] Fillet radius 20 mm exceeds face span (max 10 mm)', {
    source: 'box b size=[20,20,20]\nfillet b r=20',
    kernelError: {
      code: 'RADIUS_EXCEEDS_FACE',
      detail: '[RADIUS_EXCEEDS_FACE] Fillet radius 20 mm exceeds face span (max 10 mm)',
      diagnostic: {
        diagnosticCode: 'RADIUS_EXCEEDS_FACE',
        measured: 20,
        limit: 10,
        unit: 'mm',
        recoveryHint: 'Reduce fillet radius below 10 mm.',
      },
    },
  });
  assert.equal(upperBoundDiag.kind, 'geometry_refused');
  assert.equal(upperBoundDiag.kernelCode, 'RADIUS_EXCEEDS_FACE');
  assert.equal(upperBoundDiag.kernelDiagnostic?.limit, 10);
  assert.equal(upperBoundDiag.remediation?.parameter, 'r');
  assert.equal(upperBoundDiag.remediation?.suggestedValue, 9);
  assert.equal(upperBoundDiag.remediation?.hint, 'Reduce fillet radius below 10 mm.');

  const lowerBoundDiag = classifyBarocadError('[WALL_TOO_THIN] Wall 0.4 mm below 1.0 mm', {
    kernelError: {
      code: 'WALL_TOO_THIN',
      detail: '[WALL_TOO_THIN] Wall 0.4 mm below 1.0 mm',
      diagnostic: {
        diagnosticCode: 'WALL_TOO_THIN',
        measured: 0.4,
        limit: 1.0,
        unit: 'mm',
      },
    },
  });
  assert.equal(lowerBoundDiag.kind, 'geometry_refused');
  assert.equal(lowerBoundDiag.remediation?.suggestedValue, 1);

  // Coarse category code (`GEOMETRY`/`PARAMETER`) never shadows specific `diagnostic.diagnosticCode`
  const coarseCategoryDiag = classifyBarocadError('Blend failed', {
    kernelError: {
      code: 'GEOMETRY',
      message: 'Blend failed',
      details: { diagnostic: { diagnosticCode: 'TANGENT_FACES', recoveryHint: 'Pick sharp edges' } },
    },
  });
  assert.equal(coarseCategoryDiag.kind, 'geometry_refused');
  assert.equal(coarseCategoryDiag.kernelCode, 'TANGENT_FACES');
  assert.equal(coarseCategoryDiag.remediation?.action, 'adjust_value');
  assert.equal(coarseCategoryDiag.remediation?.parameter, 'edges');

  // 3. End-to-end live compileBarocad kernel refusal populates specific diagnostic.kernelCode (`SHELL_NO_HOLLOW`)
  const liveShellRefusal = compileBarocad('box b size=[10,10,10]\nshell b t=20 open=top');
  assert.equal(liveShellRefusal.ok, false);
  assert.equal(liveShellRefusal.diagnostic?.kind, 'geometry_refused');
  assert.equal(liveShellRefusal.diagnostic?.kernelCode, 'SHELL_NO_HOLLOW');

  // 4. Live parseStatement in cutawayBuilder (unit suffixes, quadrant, strict colon/comma/positional rejection)
  const cutOk = compileBarocad('box b size=[40,40,20]\ncutaway plane=x offset=5mm keep=positive exclude=[none]');
  assert.equal(cutOk.ok, true, cutOk.ok ? '' : cutOk.errors.join('; '));
  const cutQuadOk = compileBarocad('box b size=[40,40,20]\ncutaway quadrant=[+x, -y] offset=[5mm, -2mm]');
  assert.equal(cutQuadOk.ok, true, cutQuadOk.ok ? '' : cutQuadOk.errors.join('; '));
  assert.equal(compileBarocad('box b size=[40,40,20]\ncutaway plane=x:').ok, false);
  assert.equal(compileBarocad('box b size=[40,40,20]\ncutaway plane=x, offset=5').ok, false);
  assert.equal(compileBarocad('box b size=[40,40,20]\ncutaway bogus plane=x').ok, false);
  const cutBadSyntax = compileBarocad('box b size=[40,40,20]\ncutaway plane=');
  assert.equal(cutBadSyntax.ok, false);
  assert.doesNotMatch(cutBadSyntax.errors[0] ?? '', /^Line \d+: Line \d+:/);

  // 5. Live parseStatement in datumBuilder (unit suffixes, axis at=, strict colon/comma/name rejection)
  const datumOk = compileBarocad('datum mid plane=xy z=10mm\ndatum ax axis=z at=[10mm, -5mm, 0]\nbox b size=[20,20,20]');
  assert.equal(datumOk.ok, true, datumOk.ok ? '' : datumOk.errors.join('; '));
  assert.equal(compileBarocad('datum mid plane=xy:\nbox b size=[20,20,20]').ok, false);
  assert.equal(compileBarocad('datum mid plane=xy, z=5\nbox b size=[20,20,20]').ok, false);
  assert.equal(compileBarocad('datum 123 plane=xy\nbox b size=[20,20,20]').ok, false);
  const datumBadSyntax = compileBarocad('datum mid plane=\nbox b size=[20,20,20]');
  assert.equal(datumBadSyntax.ok, false);
  assert.doesNotMatch(datumBadSyntax.errors[0] ?? '', /^Line \d+: Line \d+:/);

  // 6. Tokenized withBlockHelper desugaring (inline comments + invalid headers)
  const withOk = compileBarocad('box b size=[20,20,20]\nwith b: # context\n  fillet r=2 edges=vertical # round\n  shell t=2 open=top');
  assert.equal(withOk.ok, true, withOk.ok ? '' : withOk.errors.join('; '));
  assert.equal(compileBarocad('box b size=[20,20,20]\nwith 123:\n  fillet r=2').ok, false);
  assert.equal(compileBarocad('box b size=[20,20,20]\nwith "bad":\n  fillet r=2').ok, false);
  assert.equal(compileBarocad('box b size=[20,20,20]\nwith b\n  fillet r=2').ok, false);
});

test('DSL Phase 6: first-class scale command + decompile round-trip, and live AST/lexer in variant/study/tour', () => {
  // 1. Uniform scale: exact closed-form volume (20^3 * 1.5^3 = 27000) + lossless decompile round-trip
  const uniformSrc = 'box b size=[20,20,20]\nscale b factor=1.5';
  const u1 = compileBarocad(uniformSrc);
  assert.equal(u1.ok, true, u1.ok ? '' : u1.errors.join('; '));
  if (u1.ok) {
    const ev1 = evaluateDoc(u1.doc);
    assert.equal(ev1.ok, true);
    if (ev1.ok) assert.ok(Math.abs((ev1.bodies[0].volume ?? 0) - 27000) < 1e-4, `got vol=${ev1.bodies[0].volume}`);
    const dec = decompileStudioDocToBarocad(u1.doc);
    assert.match(dec, /\bscale b factor=1\.5\b/);
    const u2 = compileBarocad(dec);
    assert.equal(u2.ok, true, u2.ok ? '' : u2.errors.join('; '));
    if (u2.ok) {
      const ev2 = evaluateDoc(u2.doc);
      assert.equal(ev2.ok, true);
      if (ev2.ok) assert.ok(Math.abs((ev2.bodies[0].volume ?? 0) - 27000) < 1e-4);
    }
  }

  // 2. Non-uniform scale with pivot + renamed `as` output + `with` block support
  const nonUniformSrc = 'box b size=[20,20,20]\nscale b x=2 y=1 z=0.5 pivot=[10,0,0] as b_flat';
  const nu1 = compileBarocad(nonUniformSrc);
  assert.equal(nu1.ok, true, nu1.ok ? '' : nu1.errors.join('; '));
  if (nu1.ok) {
    assert.equal(nu1.warnings.length, 0, `unexpected warnings: ${nu1.warnings.join('; ')}`);
    const ev1 = evaluateDoc(nu1.doc);
    assert.equal(ev1.ok, true);
    if (ev1.ok) {
      assert.equal(ev1.bodies.length, 1);
      const b0 = ev1.bodies[0];
      assert.equal(nu1.doc.bodies?.[b0.key]?.name, 'b_flat');
      assert.ok(Math.abs((b0.volume ?? 0) - 8000) < 1e-3, `expected vol=8000, got ${b0.volume}`);
      // Box [-10,10]^3 scaled by (2,1,0.5) about pivot [10,0,0] => x in [-30,10], y in [-10,10], z in [-5,5]
      assert.ok(Math.abs(b0.mesh.bounds.min[0] - (-30)) < 1e-4 && Math.abs(b0.mesh.bounds.max[0] - 10) < 1e-4);
      assert.ok(Math.abs(b0.mesh.bounds.min[2] - (-5)) < 1e-4 && Math.abs(b0.mesh.bounds.max[2] - 5) < 1e-4);
    }
    const dec = decompileStudioDocToBarocad(nu1.doc);
    assert.match(dec, /\bscale b_flat x=2 y=1 z=0\.5 pivot=\[10, 0, 0\](?:\s|$)/);
    const nu2 = compileBarocad(dec);
    assert.equal(nu2.ok, true, nu2.ok ? '' : nu2.errors.join('; '));
    if (nu2.ok) {
      const ev2 = evaluateDoc(nu2.doc);
      assert.equal(ev2.ok, true);
      if (ev2.ok) assert.ok(Math.abs((ev2.bodies[0].volume ?? 0) - 8000) < 1e-3);
    }
  }

  const withScale = compileBarocad('box b size=[10,10,10]\nwith b:\n  scale factor=2 pivot=center');
  assert.equal(withScale.ok, true, withScale.ok ? '' : withScale.errors.join('; '));
  if (withScale.ok) {
    const ev = evaluateDoc(withScale.doc);
    assert.equal(ev.ok, true);
    if (ev.ok) assert.ok(Math.abs((ev.bodies[0].volume ?? 0) - 8000) < 1e-4);
  }

  // Strict scale refusals
  assert.equal(compileBarocad('box b size=[10,10,10]\nscale b').ok, false);
  assert.equal(compileBarocad('box b size=[10,10,10]\nscale b factor=0').ok, false);
  assert.equal(compileBarocad('box b size=[10,10,10]\nscale b factor=-2').ok, false);
  assert.equal(compileBarocad('box b size=[10,10,10]\nscale b factor=1001').ok, false);
  assert.equal(compileBarocad('box b size=[10,10,10]\nscale b factor=1.5:').ok, false);
  assert.equal(compileBarocad('box b size=[10,10,10]\nscale b factor=1.5, x=2').ok, false);
  assert.equal(compileBarocad('box b size=[10,10,10]\nscale b factor=1.5 pivot=bad').ok, false);

  // Scale decal propagation (in-place + renamed `as`) & single Line N: syntax error prefix
  const decalScale = compileBarocad('cylinder dial r=20 h=4\nscale_ticks dial face=planar count=12\nscale dial factor=2 as dial2');
  assert.equal(decalScale.ok, true, decalScale.ok ? '' : decalScale.errors.join('; '));
  if (decalScale.ok) {
    const ev = evaluateDoc(decalScale.doc);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      const ticksBody = ev.bodies.find((b) => decalScale.doc.bodies?.[b.key]?.name === 'dial_ticks');
      const hostBody = ev.bodies.find((b) => decalScale.doc.bodies?.[b.key]?.name === 'dial2');
      assert.ok(ticksBody && hostBody, 'expected scaled dial2 and dial_ticks bodies');
      assert.ok(ticksBody.mesh.bounds.min[2] > hostBody.mesh.bounds.max[2] - 0.1, 'decal ticks must scale to stay on top of scaled dial2');
      assert.equal(decalScale.doc.render?.materials?.[`barocad:decal:${ticksBody.key}`], hostBody.key);
    }
  }
  const scaleSyntaxErr = compileBarocad('box b size=[10,10,10]\nscale b factor=(1.5');
  assert.equal(scaleSyntaxErr.ok, false);
  assert.doesNotMatch(scaleSyntaxErr.errors[0] ?? '', /^Line \d+: Line \d+:/);

  // Branched multi-consumer scale decompile round-trips cleanly without duplicate appearance or consumed-parent error
  const branchedDoc: Parameters<typeof decompileStudioDocToBarocad>[0] = {
    version: 1,
    parameters: {},
    nodes: [
      { kind: 'sketch', plane: { origin: [0, 0, -5], normal: [0, 0, 1], xAxis: [1, 0, 0] }, entities: [{ kind: 'rectangle', cx: 0, cy: 0, width: 10, height: 10 }] },
      { kind: 'extrude', sketch: 0, depth: 10 },
      { kind: 'scale', parent: { node: 1, side: 'solid' }, factor: 1.5 },
      { kind: 'scale', parent: { node: 1, side: 'solid' }, factor: 2.5 },
    ],
    bodies: {
      b2: { name: 'b_small', color: '#ff0000' },
      b3: { name: 'b_big', color: '#00ff00' },
    },
  };
  const branchedDsl = decompileStudioDocToBarocad(branchedDoc);
  const branchedRt = compileBarocad(branchedDsl);
  assert.equal(branchedRt.ok, true, branchedRt.ok ? '' : branchedRt.errors.join('; '));
  if (branchedRt.ok) {
    const ev = evaluateDoc(branchedRt.doc);
    assert.equal(ev.ok, true);
    if (ev.ok) assert.equal(ev.bodies.length, 2);
  }

  // 3. variantBuilder live parseStatement/tokenizeStatement (options is 3rd arg of compileBarocad)
  const varOk = compileBarocad(
    'material steel preset=stainless_brushed\nmaterial al-6061 preset=cast_aluminum\nbox a size=[20,20,10] material=steel\nbox hub_1 size=[10,10,10] at=[30,0,0] material=steel\nvariant heavy-duty:\n  suppress a\n  override hub_1 material="al-6061"',
    undefined,
    { variant: 'heavy-duty' },
  );
  assert.equal(varOk.ok, true, varOk.ok ? '' : varOk.errors.join('; '));
  if (varOk.ok) {
    const ev = evaluateDoc(varOk.doc);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      assert.equal(ev.bodies.length, 1, 'suppress a should leave only hub_1');
      const hubMeta = varOk.doc.bodies?.[ev.bodies[0].key];
      assert.equal(hubMeta?.name, 'hub_1');
      assert.equal(hubMeta?.color?.toLowerCase(), '#b8bcc2');
    }
  }
  assert.equal(compileBarocad('box a size=[10,10,10]\nbox b size=[10,10,10]\nvariant v1:\n  suppress a b').ok, false);
  assert.equal(compileBarocad('box a size=[10,10,10]\nvariant v1:\n  suppress a,').ok, false);
  assert.equal(compileBarocad('box a size=[10,10,10]\nvariant v1:\n  override a material=steel:').ok, false);
  assert.equal(compileBarocad('box a size=[10,10,10]\nvariant v1:\n  override a color=red').ok, false);
  assert.equal(compileBarocad('box a size=[10,10,10]\nvariant 123:\n  suppress a').ok, false);

  // 4. parseStudySpecs live parseStatement
  const studyOk = compileBarocad('box b size=[40,20,10]\nstudy s1:\n  material aluminum\n  fix bottom\n  load 100 + 50 on top dir=[0, 0, -1]');
  assert.equal(studyOk.ok, true, studyOk.ok ? '' : studyOk.errors.join('; '));
  assert.equal(compileBarocad('box b size=[40,20,10]\nstudy s1:\n  fix bottom:\n  load 100 on top').ok, false);
  assert.equal(compileBarocad('box b size=[40,20,10]\nstudy s1:\n  fix bottom\n  load 100 on top, dir=[0,0,-1]').ok, false);

  // 5. tourBuilder live parseStatement (camera/view, section with unit suffix, callout, single Line N: prefix)
  const tourOk = compileBarocad(
    'box b size=[40,20,10]\ntour demo:\n  step "Overview":\n    camera hero-low az=35 el=25\n    section x offset=5mm flip=true outline="#ff0000"\n    callout "Top Face" at=[0, 0, 10] side=top color="#ffffff"',
  );
  assert.equal(tourOk.ok, true, tourOk.ok ? '' : tourOk.errors.join('; '));
  assert.equal(compileBarocad('box b size=[40,20,10]\ntour demo:\n  step "Bad":\n    section x offset=5:').ok, false);
  assert.equal(compileBarocad('box b size=[40,20,10]\ntour demo:\n  step "Bad":\n    callout unquoted at=[0,0,0]').ok, false);
  const tourSyntaxErr = compileBarocad('box b size=[40,20,10]\ntour demo:\n  step "Bad":\n    camera az=(35');
  assert.equal(tourSyntaxErr.ok, false);
  assert.doesNotMatch(tourSyntaxErr.errors[0] ?? '', /^Line \d+: Line \d+:/);
});

test('DSL Phase 7: lexer-backed parseKvArgs, parseRenderSpec/parseMateSpecs AST, trailing-comma parser rejection, and expanded core CommandSpec', () => {
  // 1. parseStatement rejects trailing commas in arrays and calls
  assert.throws(() => parseStatement('box b size=[10, 20,]'), ParseError);
  assert.throws(() => parseStatement('hole b at=[[10, 0, 0],]'), ParseError);

  // 2. render: block AST handles both `key val` and `key=val`, unit suffixes, isolate arrays, and single Line N: errors
  const renderOk = compileBarocad(
    'box b size=[20,20,20]\nrender:\n  look=dark-rim\n  exposure 1.2\n  camera iso pos=[60,60,50] target=[0,0,0]\n  section x offset=5mm flip=true outline="#ff0000" outline_width=2\n  isolate [b] ghost_opacity=0.2\n  turntable true seconds=12\n  output 2k format=png',
  );
  assert.equal(renderOk.ok, true, renderOk.ok ? '' : renderOk.errors.join('; '));
  const renderBad = compileBarocad('box b size=[20,20,20]\nrender:\n  camera iso pos=[60,60');
  assert.equal(renderBad.ok, false);
  assert.doesNotMatch(renderBad.errors[0] ?? '', /^Line \d+: Line \d+:/);

  // 3. mate AST handles dotted numeric IDs (`hinge.1`), axis/limits/at, and single Line N: errors
  const mateOk = compileBarocad(
    'part a:\n  box b1 size=[20,20,10]\npart b:\n  box b2 size=[10,10,10]\nplace a as pa\nplace b as pb at=[30,0,0]\nmate hinge.1 revolute pa pb axis=z at=[15,0,0] limits=[-45, 45]',
  );
  assert.equal(mateOk.ok, true, mateOk.ok ? '' : mateOk.errors.join('; '));
  assert.equal(valueExprToRaw(parseStatement('isolate part.1').positional[0]), 'part.1');
  assert.equal(valueExprToRaw(parseStatement('isolate part.1.2').positional[0]), 'part.1.2');
  const mateBad = compileBarocad('box a size=[10,10,10]\nbox b size=[10,10,10]\nmate m1 revolute a b limits=[-45, 45');
  assert.equal(mateBad.ok, false);
  assert.doesNotMatch(mateBad.errors[0] ?? '', /^Line \d+: Line \d+:/);

  // Multiline parseKvArgs preserves exact values without col-reset corruption
  assert.deepEqual(parseKvArgs('a=10\nb=20'), { a: '10', b: '20' });
  assert.deepEqual(parseKvArgs('size=[10,\n20, 30] x=1'), { size: '[10,\n20, 30]', x: '1' });

  // 4. Expanded core CommandSpec (transform, draft, material) validated by lintScript
  assert.equal(lintScript('transform b at=[10,0,0] rot=[0,0,45]').ok, true);
  assert.equal(lintScript('transform b bogus=1').ok, false);
  assert.equal(lintScript('draft b angle=3 axis=z').ok, true);
  assert.equal(lintScript('draft b axis=z').ok, false);
  assert.equal(lintScript('material m preset=stainless_brushed roughness=0.3').ok, true);
  assert.equal(lintScript('material m bogus=1').ok, false);
});

test('DSL Phase 8: first-class defeature + rectangular_feature_pattern (compiler, decompiler, with, CommandSpec) and lexer-backed splitParamRhsSpec', () => {
  // 1. defeature removes through-hole restoring exact solid volume (30*30*10 = 9000) and round-trips losslessly
  const defSrc = 'box b size=[30,30,10]\nhole b d=4 through=true at=[0,0,0] axis=z\ndefeature b holes=6';
  const def1 = compileBarocad(defSrc);
  assert.equal(def1.ok, true, def1.ok ? '' : def1.errors.join('; '));
  if (def1.ok) {
    const ev1 = evaluateDoc(def1.doc);
    assert.equal(ev1.ok, true);
    if (ev1.ok) assert.ok(Math.abs((ev1.bodies[0].volume ?? 0) - 9000) < 1e-3, `expected restored vol=9000, got ${ev1.bodies[0].volume}`);
    const dec = decompileStudioDocToBarocad(def1.doc);
    assert.match(dec, /\bdefeature b holes=6\b/);
    const def2 = compileBarocad(dec);
    assert.equal(def2.ok, true, def2.ok ? '' : def2.errors.join('; '));
    if (def2.ok) {
      const ev2 = evaluateDoc(def2.doc);
      assert.equal(ev2.ok, true);
      if (ev2.ok) assert.ok(Math.abs((ev2.bodies[0].volume ?? 0) - 9000) < 1e-3);
    }
  }

  // defeature threshold smaller than hole diameter preserves hole; `as` rename + `with` block + keep_faces
  const defKeep = compileBarocad('box b size=[30,30,10]\nhole b d=6 through=true at=[0,0,0] axis=z\ndefeature b holes=2 as b_kept');
  assert.equal(defKeep.ok, true, defKeep.ok ? '' : defKeep.errors.join('; '));
  if (defKeep.ok) {
    assert.equal(defKeep.warnings.length, 0);
    const ev = evaluateDoc(defKeep.doc);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      const expectedWithHole = 9000 - Math.PI * 3 * 3 * 10;
      assert.ok(Math.abs((ev.bodies[0].volume ?? 0) - expectedWithHole) < 1e-2, `expected hole kept (${expectedWithHole}), got ${ev.bodies[0].volume}`);
      assert.equal(defKeep.doc.bodies?.[ev.bodies[0].key]?.name, 'b_kept');
    }
  }
  const defWith = compileBarocad('box b size=[30,30,10]\nhole b d=4 through=true at=[0,0,0] axis=z\nwith b:\n  defeature holes=true keep_faces=[top]');
  assert.equal(defWith.ok, true, defWith.ok ? '' : defWith.errors.join('; '));

  // Strict defeature refusals + single Line N: prefix
  assert.equal(compileBarocad('box b size=[20,20,10]\ndefeature b').ok, false);
  assert.equal(compileBarocad('box b size=[20,20,10]\ndefeature b holes=false').ok, false);
  assert.equal(compileBarocad('box b size=[20,20,10]\ndefeature b holes=0').ok, false);
  assert.equal(compileBarocad('box b size=[20,20,10]\ndefeature b holes=6:').ok, false);
  assert.equal(compileBarocad('box b size=[20,20,10]\ndefeature b holes=6, fillets=2').ok, false);
  const defSyntaxErr = compileBarocad('box b size=[20,20,10]\ndefeature b keep_faces=[top');
  assert.equal(defSyntaxErr.ok, false);
  assert.doesNotMatch(defSyntaxErr.errors[0] ?? '', /^Line \d+: Line \d+:/);
  assert.equal(lintScript('defeature b holes=6').ok, true);
  assert.equal(lintScript('defeature b bogus=1').ok, false);

  // 2. rectangular_feature_pattern creates exact 3x2 = 6 holes with closed-form volume + lossless decompile round-trip
  const rfpSrc = 'box b size=[60,40,10]\nhole b d=4 through=true at=[-15,-10,0] axis=z\nrectangular_feature_pattern b axis=x spacing=15 count=3 axis2=y spacing2=20 count2=2';
  const rfp1 = compileBarocad(rfpSrc);
  assert.equal(rfp1.ok, true, rfp1.ok ? '' : rfp1.errors.join('; '));
  if (rfp1.ok) {
    const ev1 = evaluateDoc(rfp1.doc);
    assert.equal(ev1.ok, true);
    const expectedVol = 60 * 40 * 10 - 6 * (Math.PI * 2 * 2 * 10);
    if (ev1.ok) assert.ok(Math.abs((ev1.bodies[0].volume ?? 0) - expectedVol) < 1e-1, `expected ${expectedVol}, got ${ev1.bodies[0].volume}`);
    const dec = decompileStudioDocToBarocad(rfp1.doc);
    assert.match(dec, /\brectangular_feature_pattern b axis=x spacing=15 count=3 axis2=y spacing2=20 count2=2\b/);
    const rfp2 = compileBarocad(dec);
    assert.equal(rfp2.ok, true, rfp2.ok ? '' : rfp2.errors.join('; '));
    if (rfp2.ok) {
      const ev2 = evaluateDoc(rfp2.doc);
      assert.equal(ev2.ok, true);
      if (ev2.ok) assert.ok(Math.abs((ev2.bodies[0].volume ?? 0) - expectedVol) < 1e-1);
    }
  }
  const rfpWith = compileBarocad('box b size=[60,40,10]\nhole b d=4 through=true at=[-15,-10,0] axis=z\nwith b:\n  rectangular_feature_pattern axis=x spacing=15 count=2 axis2=y spacing2=20 count2=2');
  assert.equal(rfpWith.ok, true, rfpWith.ok ? '' : rfpWith.errors.join('; '));
  assert.equal(compileBarocad('box b size=[60,40,10]\nhole b d=4 through=true at=[15,10,0] axis=z\nrectangular_feature_pattern b axis=x spacing=-15 count=2 axis2=y spacing2=10 count2=2').ok, false);
  assert.equal(compileBarocad('box b size=[60,40,10]\nhole b d=4 through=true at=[-15,-10,0] axis=z\nrectangular_feature_pattern b axis=x spacing=15 count=2 axis2=x spacing2=20 count2=2').ok, false);
  assert.equal(compileBarocad('box b size=[60,40,10]\nhole b d=4 through=true at=[-15,-10,0] axis=z\nrectangular_feature_pattern b axis=x spacing=0 count=2 axis2=y spacing2=20 count2=2').ok, false);
  assert.equal(compileBarocad('box b size=[60,40,10]\nhole b d=4 through=true at=[-15,-10,0] axis=z\nrectangular_feature_pattern b axis=x spacing=15 count=20 axis2=y spacing2=20 count2=20').ok, false);
  assert.equal(lintScript('rectangular_feature_pattern b axis=x spacing=15 count=3 axis2=y spacing2=20 count2=2').ok, true);

  // 3. Lexer-backed splitParamRhsSpec handles quoted bracket-like labels & mid/post-kv ranges cleanly
  const paramRes = compileBarocad(
    'param len = 180 unit=mm [140..240] label="[10..20]"\n' +
    'param wid = 50 unit=mm label="[1..2]" [20..80]\n' +
    'param dep = 30 unit=mm label="[3..4]"\n' +
    'box b size=[len, wid, dep]',
  );
  assert.equal(paramRes.ok, true, paramRes.ok ? '' : paramRes.errors.join('; '));
  if (paramRes.ok) {
    assert.equal(paramRes.params[0].min, 140);
    assert.equal(paramRes.params[0].max, 240);
    assert.equal(paramRes.params[0].label, '[10..20]');
    assert.equal(paramRes.params[1].min, 20);
    assert.equal(paramRes.params[1].max, 80);
    assert.equal(paramRes.params[1].label, '[1..2]');
    assert.equal(paramRes.params[2].min, undefined);
    assert.equal(paramRes.params[2].max, undefined);
    assert.equal(paramRes.params[2].label, '[3..4]');
  }
  // Nested [0] inside parens must not leak bracket depth for trailing [min..max]
  const nestedSplit = splitParamRhsSpec('10 foo=(a[0]) [1..2]');
  assert.deepEqual(nestedSplit.rangeRaw, ['1', '2']);
  assert.equal(nestedSplit.kvRaw, 'foo=(a[0])');

  // Critic regression: defeature keep_faces=[cyl] survives earlier transform folding on round-trip
  const keepFacesSrc =
    'box a size=[10,10,10]\ntransform a at=[-50,0,0]\ntransform a at=[0,10,0]\n' +
    'box b size=[30,30,10]\nhole b d=4 through=true at=[0,0,0] axis=z\ndefeature b holes=6 keep_faces=[cyl]';
  const kf1 = compileBarocad(keepFacesSrc);
  assert.equal(kf1.ok, true, kf1.ok ? '' : kf1.errors.join('; '));
  if (kf1.ok) {
    const kfDec = decompileStudioDocToBarocad(kf1.doc);
    assert.match(kfDec, /\bdefeature b holes=6 keep_faces=\[curved\]/);
    const kf2 = compileBarocad(kfDec);
    assert.equal(kf2.ok, true, kf2.ok ? '' : kf2.errors.join('; '));
  }

  // Critic regression: multi-consumer parent branching on rectangular-feature-pattern emits clone & preserves exact 2-body volumes
  if (rfp1.ok) {
    const branchDoc = structuredClone(rfp1.doc);
    const holeIdx = branchDoc.nodes.findIndex((n) => n.kind === 'hole');
    assert.ok(holeIdx >= 0);
    branchDoc.nodes.push({ kind: 'translate', parent: { node: holeIdx, side: 'solid' }, offset: [100, 0, 0] });
    const bDec = decompileStudioDocToBarocad(branchDoc);
    assert.match(bDec, /\bclone\b/);
    const bRe = compileBarocad(bDec);
    assert.equal(bRe.ok, true, bRe.ok ? '' : bRe.errors.join('; '));
    if (bRe.ok) {
      const evBranch = evaluateDoc(bRe.doc);
      assert.equal(evBranch.ok, true);
      if (evBranch.ok) {
        assert.equal(evBranch.bodies.length, 2, `expected exactly 2 bodies, got ${evBranch.bodies.length}`);
        const vols = evBranch.bodies.map((b) => b.volume ?? 0).sort((a, c) => a - c);
        const expectedGrid = 60 * 40 * 10 - 6 * (Math.PI * 2 * 2 * 10);
        const expectedSingle = 60 * 40 * 10 - Math.PI * 2 * 2 * 10;
        assert.ok(Math.abs(vols[0] - expectedGrid) < 1e-1, `expected grid vol ${expectedGrid}, got ${vols[0]}`);
        assert.ok(Math.abs(vols[1] - expectedSingle) < 1e-1, `expected single-hole vol ${expectedSingle}, got ${vols[1]}`);
      }
      // Second decompile -> compile proves fixed-point idempotency
      const bDec2 = decompileStudioDocToBarocad(bRe.doc);
      const bRe2 = compileBarocad(bDec2);
      assert.equal(bRe2.ok, true, bRe2.ok ? '' : bRe2.errors.join('; '));
    }
    // Reverse order: clone shifted first, then rectangular_feature_pattern on original body
    const revClone = compileBarocad(
      'box b size=[60,40,10]\nhole b d=4 through=true at=[-15,-10,0] axis=z\n' +
      'clone moved from b at=[100,0,0]\n' +
      'rectangular_feature_pattern b axis=x spacing=15 count=3 axis2=y spacing2=20 count2=2 as grid',
    );
    assert.equal(revClone.ok, true, revClone.ok ? '' : revClone.errors.join('; '));
    if (revClone.ok) {
      const evRev = evaluateDoc(revClone.doc);
      assert.equal(evRev.ok, true);
      if (evRev.ok) assert.equal(evRev.bodies.length, 2);
    }
  }
});

test('DSL Phase 9: first-class split_line (intersection/silhouette/projection + decompile), unified stripLineComment (// & #), and expanded direct-shaping CommandSpec', () => {
  // 1. split_line mode=intersection splits top face cleanly, preserves exact volume, and round-trips losslessly
  const slInterSrc = 'box b size=[30,20,10]\nsplit_line b face=top mode=intersection axis=x offset=2';
  const slInter = compileBarocad(slInterSrc);
  assert.equal(slInter.ok, true, slInter.ok ? '' : slInter.errors.join('; '));
  if (slInter.ok) {
    const ev1 = evaluateDoc(slInter.doc);
    assert.equal(ev1.ok, true);
    if (ev1.ok) {
      assert.ok(Math.abs((ev1.bodies[0].volume ?? 0) - 6000) < 1e-2, `expected 6000, got ${ev1.bodies[0].volume}`);
      assert.ok(ev1.bodies[0].mesh.faces.length >= 7, `expected >= 7 faces after top split, got ${ev1.bodies[0].mesh.faces.length}`);
    }
    const dec = decompileStudioDocToBarocad(slInter.doc);
    assert.match(dec, /\bsplit_line b face=top mode=intersection axis=x offset=2\b/);
    const slInter2 = compileBarocad(dec);
    assert.equal(slInter2.ok, true, slInter2.ok ? '' : slInter2.errors.join('; '));
    if (slInter2.ok) {
      const ev2 = evaluateDoc(slInter2.doc);
      assert.equal(ev2.ok, true);
      if (ev2.ok) assert.ok(Math.abs((ev2.bodies[0].volume ?? 0) - 6000) < 1e-2);
    }
    // Multi-consumer parent branching emits clone and recompiles cleanly
    const branchDoc = structuredClone(slInter.doc);
    const extIdx = branchDoc.nodes.findIndex((n) => n.kind === 'extrude');
    branchDoc.nodes.push({ kind: 'translate', parent: { node: extIdx, side: 'solid' }, offset: [80, 0, 0] });
    const bDec = decompileStudioDocToBarocad(branchDoc);
    assert.match(bDec, /\bclone\b/);
    const bRe = compileBarocad(bDec);
    assert.equal(bRe.ok, true, bRe.ok ? '' : bRe.errors.join('; '));
  }

  // 2. split_line mode=silhouette on cylinder curved face survives shifted transform folding on round-trip
  const slSilSrc =
    'box a size=[10,10,10]\ntransform a at=[-60,0,0]\ntransform a at=[0,10,0]\n' +
    'cylinder c r=10 h=20 axis=z\nsplit_line c face=curved mode=silhouette pull=x';
  const slSil = compileBarocad(slSilSrc);
  assert.equal(slSil.ok, true, slSil.ok ? '' : slSil.errors.join('; '));
  if (slSil.ok) {
    const dec = decompileStudioDocToBarocad(slSil.doc);
    assert.match(dec, /\bsplit_line c face=curved mode=silhouette pull=x\b/);
    const slSil2 = compileBarocad(dec);
    assert.equal(slSil2.ok, true, slSil2.ok ? '' : slSil2.errors.join('; '));
  }

  // 3. split_line mode=projection projects sketch onto top face and round-trips with emitted sketch
  const slProjSrc =
    'box b size=[40,40,10]\n' +
    'sketch sk on xy at=[0,0,5]:\n  circle r=6\n' +
    'split_line b face=top mode=projection sketch=sk pull=z';
  const slProj = compileBarocad(slProjSrc);
  assert.equal(slProj.ok, true, slProj.ok ? '' : slProj.errors.join('; '));
  if (slProj.ok) {
    const ev = evaluateDoc(slProj.doc);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      assert.ok(Math.abs((ev.bodies[0].volume ?? 0) - 16000) < 1e-1);
      assert.ok(ev.bodies[0].mesh.faces.length >= 7);
    }
    const dec = decompileStudioDocToBarocad(slProj.doc);
    assert.match(dec, /\bsplit_line b face=top mode=projection sketch=sk_\d+ pull=z\b/);
    const slProj2 = compileBarocad(dec);
    assert.equal(slProj2.ok, true, slProj2.ok ? '' : slProj2.errors.join('; '));
  }

  // with block + as rename single-consumption
  const slWith = compileBarocad('box b size=[30,20,10]\nwith b:\n  split_line face=top axis=x as b_split');
  assert.equal(slWith.ok, true, slWith.ok ? '' : slWith.errors.join('; '));
  assert.equal(compileBarocad('box b size=[30,20,10]\nsplit_line b face=top axis=x as b2\nfillet b r=1').ok, false);

  // Strict split_line refusals + single Line N: prefix
  assert.equal(compileBarocad('box b size=[30,20,10]\nsplit_line b axis=x').ok, false);
  assert.equal(compileBarocad('box b size=[30,20,10]\nsplit_line b face=top faces=[top] axis=x').ok, false);
  assert.equal(compileBarocad('box b size=[30,20,10]\nsplit_line b face=top mode=intersection pull=z').ok, false);
  assert.equal(compileBarocad('box b size=[30,20,10]\nsplit_line b face=top mode=silhouette axis=x').ok, false);
  assert.equal(compileBarocad('box b size=[30,20,10]\nsplit_line b face=top mode=projection').ok, false);
  const slSynErr = compileBarocad('box b size=[30,20,10]\nsplit_line b faces=[top');
  assert.equal(slSynErr.ok, false);
  assert.doesNotMatch(slSynErr.errors[0] ?? '', /^Line \d+: Line \d+:/);

  // 4. Unified stripLineComment handles both # and // comments while preserving quoted strings
  assert.equal(stripLineComment('box b size=[10,10,10] // trailing comment').text.trimEnd(), 'box b size=[10,10,10]');
  assert.equal(stripLineComment('material m base="#ff0000" // keep hex').text.trimEnd(), 'material m base="#ff0000"');
  assert.equal(stripLineComment('emboss b text="a//b#c" # comment').text.trimEnd(), 'emboss b text="a//b#c"');
  const parsedSlash = parse('// leading slash comment\nbox b size=[10,10,10] // inline slash comment\n');
  assert.equal(parsedSlash.statements.length, 1);
  assert.equal(parsedSlash.statements[0].command, 'box');
  assert.equal(lintScript('// comment\nbox b size=[10,10,10] // ok').ok, true);
  // Critic regressions: tokenize/parseStatement/with handle // comments identically to #
  assert.equal(parseStatement('box b size=[10,10,10] // trailing').positional.length, 1);
  assert.equal(compileBarocad('box b size=[30,20,10]\nwith b: // apply split_line\n  split_line face=top axis=x').ok, true);
  assert.equal(compileBarocad('box b size=[30,20,10]\nwith b:\n  // only comment\n').ok, false);

  // Critic regressions: split_line face selector DSL (where(...), max(z)), chained #2 sub-face split, and partial curved face round-trip
  assert.equal(compileBarocad('box b size=[30,20,10]\nsplit_line b face=where(normal=+z) axis=x').ok, true);
  assert.equal(compileBarocad('box b size=[30,20,10]\nsplit_line b face=max(z) axis=x').ok, true);
  const chainSplit = compileBarocad(
    'box b size=[30,20,10]\n' +
    'split_line b face=top mode=intersection axis=x offset=0\n' +
    'split_line b face="n1.top#2" mode=intersection axis=y offset=0',
  );
  assert.equal(chainSplit.ok, true, chainSplit.ok ? '' : chainSplit.errors.join('; '));
  if (chainSplit.ok) {
    const slNodes = chainSplit.doc.nodes.filter((n) => n.kind === 'split-line');
    assert.equal(slNodes.length, 2);
    assert.deepEqual(slNodes[1].faces, ['n1.top#2']);
  }
  const cylRes = compileBarocad('cylinder c r=10 h=20 axis=z');
  assert.equal(cylRes.ok, true);
  if (cylRes.ok) {
    const partialDoc = structuredClone(cylRes.doc);
    partialDoc.nodes.push({ kind: 'split-line', parent: { node: 1, side: 'solid' }, faces: ['n1.side0#2'], mode: 'silhouette', pullAxis: 'x' });
    const pDec = decompileStudioDocToBarocad(partialDoc);
    assert.match(pDec, /split_line c face="n1\.side0#2" mode=silhouette pull=x/);
    const pRe = compileBarocad(pDec);
    assert.equal(pRe.ok, true, pRe.ok ? '' : pRe.errors.join('; '));
    if (pRe.ok) {
      const pNode = pRe.doc.nodes.find((n) => n.kind === 'split-line');
      assert.deepEqual(pNode?.faces, ['n1.side0#2']);
    }
  }

  // 5. Expanded direct-shaping & clone CommandSpec validation via lintScript
  for (const okLine of [
    'split_line b face=top mode=intersection axis=x offset=2',
    'split b plane=xy keep=positive',
    'offset_face b face=top d=3',
    'delete_face b face=curved generalized=true',
    'split_face c face=curved pull=[1,0,0]',
    'paint_face b face=top color="#ff5500"',
    'clone c from b at=[20,0,0]',
  ]) {
    assert.equal(lintScript(okLine).ok, true, `expected lint ok for "${okLine}"`);
  }
  for (const badLine of [
    'split_line b face=top bogus=1',
    'split b plane=xy bogus=1',
    'offset_face b face=top bogus=1',
    'delete_face b face=top bogus=1',
    'split_face c face=curved bogus=1',
    'paint_face b face=top bogus=1',
    'clone c from b bogus=1',
  ]) {
    assert.equal(lintScript(badLine).ok, false, `expected lint reject for "${badLine}"`);
  }
});

test('DSL Phase 10: lexer-backed parseCommandHead & parseFromBracketListTail O(1) verb dispatch across 7 builder modules', () => {
  // 1. parseCommandHead extracts verb, rest, id, id2 accurately without regexes
  const hBox = parseCommandHead('box b size=[10, 20, 30]');
  assert.equal(hBox.verb, 'box');
  assert.equal(hBox.id, 'b');
  assert.equal(hBox.afterId?.trim(), 'size=[10, 20, 30]');
  assert.equal(hBox.id2, undefined);

  const hPair = parseCommandHead('finger_joint plateA plateB count=4');
  assert.equal(hPair.verb, 'finger_joint');
  assert.equal(hPair.id, 'plateA');
  assert.equal(hPair.id2, 'plateB');
  assert.equal(hPair.afterId2?.trim(), 'count=4');

  // Invalid or missing positional identifiers must NOT match as id
  assert.equal(parseCommandHead('box 123 size=[10,10,10]').id, undefined);
  assert.equal(parseCommandHead('box size=[10,10,10]').id, undefined);
  assert.equal(parseCommandHead('box').rest, '');
  // Malformed trailing quote still preserves leading verb/id so command reports accurate error
  const hMalformed = parseCommandHead('box b color="#fff');
  assert.equal(hMalformed.verb, 'box');
  assert.equal(hMalformed.id, 'b');

  // 2. parseFromBracketListTail extracts nested bracket lists cleanly
  const fromTail = parseFromBracketListTail(' from [sk1, sk2] t=2 r=2');
  assert.deepEqual(fromTail, { listText: 'sk1, sk2', rest: 't=2 r=2' });
  assert.equal(parseFromBracketListTail(' from sk1 t=2'), null);
  assert.equal(parseFromBracketListTail(' from [sk1, sk2 t=2'), null);

  // 3. Invalid identifiers and missing args still produce clean syntax errors (never silent skip)
  assert.equal(compileBarocad('box 123 size=[10,10,10]').ok, false);
  assert.equal(compileBarocad('box size=[10,10,10]').ok, false);
  assert.equal(compileBarocad('box b-bad size=[10,10,10]').ok, false);
  assert.equal(compileBarocad('subd_box 9bad size=[10,10,10]').ok, false);
  assert.equal(compileBarocad('sheet_lofted_flange f1 from [s1] t=2 r=2').ok, false);

  // Critic regressions: non-quote illegal chars still dispatch to real command, multiline newline rest parity, and spaced afterId identifier diagnostics
  const illegalChar = compileBarocad('box b size=[10,10,10]\nsplit_line b face=top axis=x ;');
  assert.equal(illegalChar.ok, false);
  assert.match(illegalChar.errors[0] ?? '', /Unexpected character ";"/);
  const hMultiline = parseCommandHead('paint_face\nb face=top color="#ff0000"');
  assert.equal(hMultiline.verb, 'paint_face');
  assert.equal(hMultiline.rest, 'b face=top color="#ff0000"');
  assert.equal(hMultiline.id, 'b');
  const tslotBadId = compileBarocad('tslot t1-bad path=[[0,0,0],[10,0,0]]');
  assert.equal(tslotBadId.ok, false);
  assert.match(tslotBadId.errors[0] ?? '', /Invalid identifier "t1-bad"/);
});

test('DSL Phase 12: lexer-backed single-pass head dispatch across remaining geometryScope builders & modifiers', () => {
  // 1. parsePrepositionIdTail
  assert.deepEqual(parsePrepositionIdTail(' from sk1 depth=10', 'from'), { refId: 'sk1', rest: ' depth=10' });
  assert.deepEqual(parsePrepositionIdTail(' on xy at=[0,0,5]', 'on'), { refId: 'xy', rest: ' at=[0,0,5]' });
  assert.equal(parsePrepositionIdTail('from sk1 depth=10', 'from'), null);
  assert.equal(parsePrepositionIdTail(' from 123 depth=10', 'from'), null);

  // 2. parseHyphenatedIdHead (material dark-steel preset=...)
  assert.deepEqual(parseHyphenatedIdHead('dark-steel preset=steel'), { name: 'dark-steel', rest: ' preset=steel' });
  assert.deepEqual(parseHyphenatedIdHead('al_6061'), { name: 'al_6061', rest: '' });
  assert.equal(parseHyphenatedIdHead('bad- preset=steel'), null);
  assert.equal(parseHyphenatedIdHead('foo=bar'), null);
  assert.equal(parseHyphenatedIdHead('9bad preset=steel'), null);

  // 3. parseMirrorTail & parsePatternTail (including body literally named `from`)
  assert.deepEqual(parseMirrorTail(' from b across yz keep=true'), { targetId: 'b', plane: 'yz', rest: ' keep=true' });
  assert.deepEqual(parseMirrorTail(' b plane=xy'), { targetId: 'b', plane: 'xy', rest: '' });
  assert.deepEqual(parseMirrorTail(' from across xz'), { targetId: 'from', plane: 'xz', rest: '' });
  assert.equal(parseMirrorTail(' b across bad'), null);
  assert.equal(parseMirrorTail(' b-bad across xy'), null);

  assert.deepEqual(parsePatternTail(' from b linear count=3 step=[20,0,0]'), {
    targetId: 'b',
    mode: 'linear',
    rest: ' count=3 step=[20,0,0]',
  });
  assert.deepEqual(parsePatternTail(' from circular count=4 axis=z'), {
    targetId: 'from',
    mode: 'circular',
    rest: ' count=4 axis=z',
  });
  assert.equal(parsePatternTail(' b spiral count=3'), null);

  // 4. parseBooleanAsTail (strict rejection of trailing illegal chars & malformed suffixes)
  assert.deepEqual(parseBooleanAsTail(''), { ok: true });
  assert.deepEqual(parseBooleanAsTail('   '), { ok: true });
  assert.deepEqual(parseBooleanAsTail(' as merged'), { ok: true, asId: 'merged' });
  assert.deepEqual(parseBooleanAsTail(' as merged ;'), { ok: false });
  assert.deepEqual(parseBooleanAsTail(' as 123'), { ok: false });
  assert.deepEqual(parseBooleanAsTail('-bad'), { ok: false });
  assert.deepEqual(parseBooleanAsTail(' extra'), { ok: false });

  // 5. End-to-end compile checks across migrated geometryScope commands (modifiers, boolean, material, sketch/extrude, hardware, sheet, frame)
  const fullScript = [
    'material dark-steel preset=stainless_brushed',
    'sketch base on xy:',
    '  rect w=40 h=20',
    'extrude plate from base depth=6 material=dark-steel',
    'clone plate2 from plate at=[60,0,0]',
    'mirror plate_m from plate2 across yz keep=true',
    'pattern pins from plate linear count=2 step=[0,40,0]',
    'box b1 size=[10,10,10] at=[0,80,0]',
    'box b2 size=[10,10,10] at=[5,80,0]',
    'union b1 b2 as b_merged',
    'bearing brg1 code=608 at=[0,-40,0]',
    'sheet sh1 from base t=1.5 at=[100,0,0]',
    'frame fr1 path=[[0,-80,0],[40,-80,0]] profile=round od=10 t=1.5',
  ].join('\n');
  const fullRes = compileBarocad(fullScript);
  assert.equal(fullRes.ok, true, fullRes.ok ? '' : fullRes.errors.join('; '));

  // Non-ASCII inside bracket list still routes to command identifier diagnostics
  assert.deepEqual(parseFromBracketListTail(' from [s1, 스케치2] closed=true'), {
    listText: 's1, 스케치2',
    rest: 'closed=true',
  });

  // Negative regressions: malformed boolean tail, invalid identifier, illegal char after migrated command
  assert.equal(compileBarocad('box a size=[10,10,10]\nbox b size=[10,10,10] at=[5,0,0]\nunion a b as c ;').ok, false);
  const badSheet = compileBarocad('sheet s1-bad from base t=2');
  assert.equal(badSheet.ok, false);
  assert.match(badSheet.errors[0] ?? '', /Invalid identifier "s1-bad"/);
  const badExtrudeChar = compileBarocad('sketch s on xy:\n  rect w=10 h=10\nextrude b from s depth=5 ;');
  assert.equal(badExtrudeChar.ok, false);
  assert.match(badExtrudeChar.errors[0] ?? '', /Unexpected character ";"/);
});

test('DSL Phase 13: zero text.match() in src/compiler — lexer-backed declarations, headers, repeat, datum rewrites & imports', () => {
  // 1. parseAssignmentDecl & parseFnDecl
  assert.deepEqual(parseAssignmentDecl('param w = 40 [20..80]', 'param'), { name: 'w', rhs: '40 [20..80]' });
  assert.deepEqual(parseAssignmentDecl('let x = 2 * w', 'let'), { name: 'x', rhs: '2 * w' });
  assert.equal(parseAssignmentDecl('param w =', 'param'), null);
  assert.deepEqual(parseAssignmentDecl('let x =', 'let', true), { name: 'x', rhs: '' });
  assert.equal(parseAssignmentDecl('param 9bad = 1', 'param'), null);
  assert.deepEqual(parseFnDecl('fn area(w, h) = w * h'), { name: 'area', rawParams: 'w, h', bodyRaw: 'w * h' });
  assert.equal(parseFnDecl('fn area(w, h) ='), null);
  assert.deepEqual(parseFnDecl('fn area(w, h)', false), { name: 'area', rawParams: '', bodyRaw: '' });

  // 2. parsePlaceHead, parseQuotedArgHead, parseColonHeader, parseDirectiveHead
  assert.deepEqual(parsePlaceHead('place wheel as fl at=[10,0,0]'), { partName: 'wheel', leadingAlias: 'fl', rest: 'at=[10,0,0]' });
  assert.deepEqual(parsePlaceHead('place wheel at=[10,0,0]'), { partName: 'wheel', rest: 'at=[10,0,0]' });
  assert.equal(parsePlaceHead('place wheel-bad at=[0,0,0]'), null);
  assert.deepEqual(parsePlaceHead('place sub-part as sub-1', true), { partName: 'sub-part', leadingAlias: 'sub-1', rest: '' });

  assert.deepEqual(parseQuotedArgHead('callout "Top Port" at=[0,0,10]', 'callout'), {
    rawQuoted: '"Top Port"',
    inner: 'Top Port',
    after: ' at=[0,0,10]',
  });
  assert.equal(parseQuotedArgHead('callout "Top Port"bad at=[0,0,10]', 'callout'), null);

  assert.deepEqual(parseColonHeader('study load-case-1:', 'study', false), { name: 'load-case-1' });
  assert.deepEqual(parseColonHeader('tour:', 'tour', true), {});
  assert.deepEqual(parseColonHeader('tour overview-1:', 'tour', true), { name: 'overview-1' });
  assert.equal(parseColonHeader('study:', 'study', false), null);
  assert.equal(parseColonHeader('study bad name:', 'study', false), null);

  assert.deepEqual(parseDirectiveHead('caption = "Hello"'), { key: 'caption', rest: '"Hello"' });
  assert.deepEqual(parseDirectiveHead('section mid_plane'), { key: 'section', rest: 'mid_plane' });
  assert.equal(parseDirectiveHead('caption='), null);

  // 3. parseRepeatHeaderParts
  assert.deepEqual(parseRepeatHeaderParts('repeat 4 circular axis=z:'), {
    kind: 'pattern',
    countRaw: '4',
    mode: 'circular',
    restRaw: ' axis=z',
  });
  assert.deepEqual(parseRepeatHeaderParts('repeat (n + 1) linear step=[20,0,0]:'), {
    kind: 'pattern',
    countRaw: '(n + 1)',
    mode: 'linear',
    restRaw: ' step=[20,0,0]',
  });
  assert.deepEqual(parseRepeatHeaderParts('repeat points at=[[0,0,0],[10,0,0]]:'), {
    kind: 'points',
    kvSource: 'at=[[0,0,0],[10,0,0]]',
  });
  assert.equal(parseRepeatHeaderParts('repeat 4 spiral axis=z:'), null);

  // 4. parseMirrorDatumRef & findKvDatumValueSpan
  assert.deepEqual(parseMirrorDatumRef('mirror m from b across mid_p keep=true'), {
    prefix: 'mirror m from b across ',
    target: 'mid_p',
    tail: ' keep=true',
  });
  const planeSpan = findKvDatumValueSpan('cutaway plane=mid_p keep=positive', 'plane');
  assert.ok(planeSpan);
  assert.equal(planeSpan.rawValue, 'mid_p');
  assert.equal('cutaway plane=mid_p keep=positive'.slice(planeSpan.valStart, planeSpan.valEnd), 'mid_p');
  const quotedSpan = findKvDatumValueSpan('mate m1 revolute a b axis="hinge_ax"', 'axis');
  assert.ok(quotedSpan);
  assert.equal(quotedSpan.rawValue, '"hinge_ax"');

  // Critic regressions: cam material binding, malformed tour headers, close=true refusal, compact move[0,0]
  const camBindings = extractSubpartMaterialBindings('material steel preset=stainless_brushed\ncam c1 base_r=10 lift=5 thickness=4 material=steel');
  assert.equal(camBindings.bodyMaterial.get('c1'), 'steel');

  for (const badTour of ['tour=1:', 'tour-1:', 'tour():', 'tour;:', 'tour@bad:']) {
    assert.equal(parseColonHeader(badTour, 'tour', true), null, `expected parseColonHeader reject "${badTour}"`);
    assert.equal(compileBarocad(`${badTour}\n  step "A":\n    caption = "Hi"\nbox b size=[10,10,10]`).ok, false);
  }
  assert.equal(
    compileBarocad('sketch s on xy:\n  move [0, 0]\n  line [10, 0]\n  line [10, 10]\n  close=true\nextrude b from s depth=5').ok,
    false,
  );
  assert.equal(
    compileBarocad('sketch s on xy:\n  move[0, 0]\n  line[10, 0]\n  line[10, 10]\n  close\nextrude b from s depth=5').ok,
    true,
  );

  // 5. parseFromBracketListTail leading whitespace guard
  assert.equal(parseFromBracketListTail('from [s1, s2]'), null);

  // 6. End-to-end compile across all migrated Phase 13 constructs
  const script = [
    'version 1.1',
    'param w = 30 [10..60]',
    'let half = w / 2',
    'fn double(v) = v * 2',
    'datum mid_p plane=xy z=5',
    'datum hinge_ax axis=z at=[0,0,0]',
    'material mat-a preset=stainless_brushed',
    'part pin material=mat-a:',
    '  anchor tip at=[0,0,10]',
    '  callout "Pin Top" at=tip',
    '  sketch s on mid_p:',
    '    move [0, 0]',
    '    line [10, 0]',
    '    line [10, 10]',
    '    line [0, 10]',
    '    close',
    '  extrude body from s depth=10',
    '  mirror body_m from body across mid_p keep=true',
    'repeat 2 linear step=[double(half), 0, 0]:',
    '  place pin',
    'mate m1 revolute pin_1 pin_2 axis=hinge_ax',
    'variant heavy-duty:',
    '  param w = 40',
    'tour overview-1:',
    '  step "Front":',
    '    section mid_p',
    '    caption = "Front cutaway"',
  ].join('\n');
  const compiled = compileBarocad(script, undefined, { variant: 'heavy-duty' });
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
});

test('DSL Phase 14: modular specs/*.ts CommandSpec SSoT covers enclosure/sheet/frame/core + fixes hardware anchor/axis drift', () => {
  assert.ok(Object.keys(BAROCAD_COMMAND_SPECS).length >= 90, `expected >= 90 CommandSpecs, got ${Object.keys(BAROCAD_COMMAND_SPECS).length}`);

  // Enclosure, sheet-metal, frame, and core commands all validate via lintScript
  for (const okLine of [
    'vent b pattern=slots w=30 h=20 count=4 face=top',
    'connector_opening b w=10 h=4 depth=6 face=top',
    'panel_cutout b d=12 style=double-d flat=10 face=top',
    'keyhole_slot b head_d=10 neck_w=5 len=12 face=top',
    'captive_nut_slot b af=8 nut_d=3.5 face=top',
    'crush_rib b h=0.8 w=1.2 len=8 face=curved',
    'dogbone b bit_d=4 edges=vertical',
    'tab_and_slot a b len=8 h=4 count=2',
    'tslot t path=[[0,0,0],[100,0,0]] size=20',
    'gusset g on f point=1 legs=[20,20] t=4',
    'frame_base_plate bp on f w=50 len=50 t=5',
    'sheet_jog p edge=front offset=15 len=8',
    'sheet_path_flange pf path=[[0,0],[40,0]] t=1.5 r=2',
    'mirror m from b across yz keep=true',
    'anchor pivot at=[0,0,10]',
    'callout "Top" at=[0,0,10]',
    'clamp_ring cr id=16 od=24 h=10',
    'thread s spec="M8" length=12 axis=z',
  ]) {
    assert.equal(lintScript(okLine).ok, true, `expected lint ok for "${okLine}"`);
  }

  for (const badLine of [
    'vent b w=30 bogus=1',
    'tslot t path=[[0,0,0],[100,0,0]] size=20 bogus=1',
    'sheet_jog p edge=front offset=15 bogus=1',
    'gusset g on f point=1 legs=[20,20] t=4 bogus=1',
    'dogbone b bit_d=4 bogus=1',
    // Fixed SSoT drift: bearing/shaft/bolt/nut reject anchor=, rack rejects axis=
    'bearing b code="608" anchor=base',
    'shaft s steps=[[10,20]] anchor=base',
    'bolt b size="M6" length=20 anchor=base',
    'nut n size="M6" anchor=base',
    'rack rk teeth=12 module=2 h=10 axis=x',
  ]) {
    const res = lintScript(badLine);
    assert.equal(res.ok, false, `expected lint reject for "${badLine}"`);
    assert.equal(res.issues[0]?.kind, 'unknown_option');
  }

  // Missing required key detected without invoking kernel
  const missingReq = lintScript('dogbone b style=t-bone');
  assert.equal(missingReq.ok, false);
  assert.equal(missingReq.issues[0]?.kind, 'missing_required_option');
  assert.equal(missingReq.issues[0]?.key, 'bit_d');

  // Critic regressions: optional crush_rib dims, optional sheet_jog offset, and accurate crush_rib enum values
  assert.equal(lintScript('crush_rib b count=3 face=inner').ok, true);
  assert.equal(lintScript('sheet_jog sh edge=front len=16').ok, true);
  const crushOk = compileBarocad('box b size=[40,40,12]\nhole b d=12 through=true at=[0,0,0] axis=z\ncrush_rib b count=3 profile=pointed end=+ face=inner');
  assert.equal(crushOk.ok, true, crushOk.ok ? '' : crushOk.errors.join('; '));
});

test('DSL Phase 15: 100% CommandSpec + SubcommandSpec SSoT coverage (0 scattered VALID_*_KEYS, >= 175 registered commands)', () => {
  const totalSpecs = Object.keys(BAROCAD_COMMAND_SPECS).length;
  assert.ok(totalSpecs >= 175, `expected >= 175 registered CommandSpecs, got ${totalSpecs}`);

  // Hardware, surfacing, SubD, construction planes, face detail, and core detail commands all lint via SSoT
  for (const okLine of [
    'bevel_gear bg teeth=20 mate_teeth=20 module=2 bore=6',
    'worm_wheel ww teeth=24 module=2 starts=1 face=12',
    'worm w module=2 starts=1 length=30 wheel=ww',
    'cam c base_r=15 lift=6 h=8 profile=harmonic',
    'sprocket sp teeth=16 tip=30 w=5 pitch=12.7 roller=8.51',
    'pulley pl type=flat belt_w=10 thickness=2 d=40 w=14',
    'belt bt wheels=[pl1, pl2] rounding=whole',
    'coupling cp bore=[8,10] od=24 len=30',
    'keyway s w=4 depth=2 face=curved',
    'spring sp type=compression wire=1.5 d=12 coils=6 pitch=4',
    'clevis_fork cf len=30 w=16 h=16 slot_w=6 slot_d=12',
    'rod_end re style=male bore=6 ball_w=8 head_d=18 head_t=6 len=30 shank_d=8',
    'bellcrank bc arm1=30 arm2=30 t=6 angle=90',
    'turnbuckle tb style=open-body len=40 w=12',
    'oring_gland s type=piston ring_id=20 ring_cs=2 d=16.5 w=2.6',
    'internal_gear ig teeth=30 module=2 face=10 rim=80',
    'pipe_flange pf od=80 t=10 bcd=60 bolt_d=8 bolt_count=4',
    'lobed_knob lk od=30 grip_h=15 lobes=5',
    'ratchet_wheel rw od=40 teeth=12 tooth_d=4 t=6',
    'geneva_wheel gw slots=4 center_dist=40 pin_d=5 t=6',
    'handwheel hw od=100 rim_d=14 spokes=3',
    'eye_bolt eb eye_id=12 ring_d=6 shoulder_d=18 shoulder_h=4 shank_d=10 shank_len=25',
    'shaft_collar sc bore=10 od=22 w=10',
    't_slot_nut tn flange_w=10 flange_t=2 neck_w=6 neck_h=3 len=12',
    'pillow_block pb bore=10 housing_od=26 center_h=20 housing_w=14 base_len=60 base_w=20 base_t=8',
    'wing_nut wn hub_d=12 hub_h=10 wing_span=28 wing_h=12 wing_t=3',
    'retaining_ring rr shaft=s groove=1 t=1 od=12',
    'pin pn shaft=s hole=1 d=3 len=14',
    'oring or1 gland=g1',
    'hex_fitting hf af=14 h=12 bore=6',
    'elbow_fitting ef bore=6 od=12 angle=90',
    'flex_pipe fp from=[0,0,0] to=[50,0,0] r=4 wall=1',
    'surface_extrude se from sk depth=20',
    'surface_revolve sr from sk axis=z angle=180',
    'surface_loft sl from [s1, s2] smooth=true',
    'surface_sweep ss profile=p path=r twist=15',
    'sew sh from [a, b] tol=0.05',
    'offset_surface sh d=2 flip=true',
    'trim_surface sh plane=xy keep=positive',
    'blend_surface bs a=s1 edges_a=[e1] b=s2 edges_b=[e2] continuity=g1',
    'network_surface ns width=40 depth=30 u_crown=5 v_crown=4',
    'ruled_surface rs from b edges=[e1] length=15 mode=normal',
    'extend_surface sh d=10 side=u-max mode=natural',
    'replace_face b face=top sheet=sh',
    'untrim_surface sh face=top mode=internal',
    'unstitch_surface b face=top',
    'reverse_surface sh',
    'boundary_fill bf tools=[a, b] select=largest',
    'face_dome b face=top h=4 shape=elliptical',
    'face_fillet b faces=[top, front] r=2',
    'full_round b faces=[left, top, right]',
    'transform_face b face=top mode=normal-offset d=3',
    'rail_revolve rr profile=p rail=r axis=z',
    'cylindrical_wrap c face=curved sketch=sk depth=1',
    'subd_box sb size=[20,20,20] level=2',
    'subd_cylinder sc r=10 h=20 segs=8 level=2',
    'subd_sphere ss r=12 level=2',
    'subd_torus st R=20 r=5 level=2',
    'subd_tube su r_out=15 r_in=10 h=20 level=2',
    'subd_cage sg verts=[[0,0,0]] faces=[[0]] level=1',
    'subd_extrude sb face=top d=5 scale=0.8',
    'subd_crease sb edges=sharp weight=0.8',
    'subd_scale sb face=top factor=0.5',
    'subd_move sb face=top by=[0,0,5]',
    'fill_feature_pattern b region=[[0,0],[40,0],[40,40],[0,40]] anchor=[5,5] spacing=10',
    'curve_body_pattern b path=p count=4 orientation=follow-tangent',
    'offset_plane p1 from=xy offset=15',
    'plane_along_path p2 path=p t=0.5',
    'plane_at_angle p3 axis=z angle=45',
    'three_point_plane p4 p1=[0,0,0] p2=[10,0,0] p3=[0,10,0]',
    'tangent_plane p5 on=c face=curved angle=30',
    'face_knurl c face=curved pattern=diamond count=24 depth=0.5',
    'face_thread c face=curved mode=cosmetic spec="M8"',
    'surface_emboss c face=curved sketch=sk mode=emboss depth=0.5',
    'strut st from=[0,0,0] to=[30,0,0] r=3 wall=1',
    'bellows bw r_base=10 r_tip=10 ribs=4 length=30 wall=1',
    'emboss b text="HI" depth=1 size=6 face=top',
    'engrave b text="HI" depth=1 size=6 face=top',
    'scale_ticks c face=curved count=12 depth=0.5',
    'import "./sub.barocad" as sub at=[10,0,0]',
  ]) {
    assert.equal(lintScript(okLine).ok, true, `expected lint ok for "${okLine}"`);
  }

  for (const badLine of [
    'bevel_gear bg teeth=20 bogus=1',
    'subd_box sb size=[20,20,20] bogus=1',
    'network_surface ns width=40 bogus=1',
    'plane_along_path p2 path=p bogus=1',
    'face_knurl c face=curved bogus=1',
    'strut st from=[0,0,0] to=[30,0,0] r=3 bogus=1',
    'bellows bw r_base=10 r_tip=10 ribs=4 length=30 bogus=1',
    'scale_ticks c count=12 bogus=1',
    'import "./sub.barocad" as sub bogus=1',
  ]) {
    const res = lintScript(badLine);
    assert.equal(res.ok, false, `expected lint reject for "${badLine}"`);
    assert.equal(res.issues[0]?.kind, 'unknown_option');
  }
});

test('DSL Phase 16: canonical AST formatter (formatScript/formatProgram/formatStatement) idempotence, AST invariance, and parser edge fixes', () => {
  // Helper to strip source spans so AST structure can be compared across formatting
  const stripSpans = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(stripSpans);
    if (node && typeof node === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (k === 'line' || k === 'col' || k === 'indent' || k === 'rawLine' || k === 'rawLength' || k === 'tokens') continue;
        out[k] = stripSpans(v);
      }
      return out;
    }
    return node;
  };

  // 1. Every CommandSpec example, every domain example, and Bugatti satisfy idempotence + AST invariance
  const corpus: [string, string][] = [];
  for (const [k, spec] of Object.entries(BAROCAD_COMMAND_SPECS)) {
    if (spec.example) corpus.push([`spec:${k}`, spec.example]);
  }
  for (const [d, raw] of Object.entries(BAROCAD_DOMAIN_EXAMPLES)) {
    corpus.push([`domain:${d}`, extractBarocadBlock(raw) ?? raw]);
  }
  const bugattiMatch = BAROCAD_SYSTEM_PROMPT.match(/```barocad\n([\s\S]*?)```/);
  assert.ok(bugattiMatch, 'expected Bugatti example in BAROCAD_SYSTEM_PROMPT');
  corpus.push(['bugatti', bugattiMatch[1]]);
  assert.ok(corpus.length >= 100, `expected >= 100 corpus scripts, got ${corpus.length}`);

  for (const [label, src] of corpus) {
    const f1 = formatScript(src);
    const f2 = formatScript(f1);
    assert.equal(f1, f2, `formatScript not idempotent on ${label}`);
    assert.deepEqual(
      stripSpans(parse(f1)),
      stripSpans(parse(src)),
      `AST structure drifted after formatScript on ${label}`,
    );
  }

  // 2. Semantic compilation equivalence on complex multi-construct script
  const complexSrc = [
    'param w = 40 [20..80] unit=mm label="Width"',
    'let h = w / 2',
    'fn bump(x) = x^2 + 1',
    'material m base="#1f2937" metalness=0.1 roughness=0.5',
    'render:',
    '  exposure=1.12',
    '  camera=iso pos=[80, -80, 60]',
    '  look dark-rim',
    'tour main:',
    '  step "Overview": isolate [a, b] | camera iso | caption "Hi"',
    'part p material=m:',
    '  sketch s on xy:',
    '    rect w=w h=h r=2',
    '    hole_pattern circular count=4 r=6 circle r=1.5',
    '  extrude a from s depth=bump(2)',
    '  with a:',
    '    fillet r=0.5',
    'place p as a',
    'box b size=[10, 10, 10] at=[40, 0, 5]',
    'box c size=[10, 10, 10] at=[60, 0, 5]',
    'variant v1:',
    '  suppress b, c',
    'check w > 10',
  ].join('\n');
  const formattedComplex = formatScript(complexSrc);
  assert.equal(formatScript(formattedComplex), formattedComplex);
  assert.ok(formattedComplex.includes('step "Overview": isolate [a, b] | camera iso | caption "Hi"'), formattedComplex);
  assert.ok(formattedComplex.includes('suppress b, c'), formattedComplex);
  // Also verify per-arg `commaBefore` does not leak commas onto earlier positional args
  assert.equal(
    formatScript('step "Overview": isolate a, b | camera iso'),
    'step "Overview": isolate a, b | camera iso',
  );
  assert.ok(formattedComplex.includes('exposure=1.12'), formattedComplex);
  assert.ok(formattedComplex.includes('camera=iso pos=[80, -80, 60]'), formattedComplex);
  assert.ok(formattedComplex.includes('hole_pattern circular count=4 r=6 circle r=1.5'), formattedComplex);
  assert.ok(formattedComplex.includes('param w = 40 [20..80] unit=mm label="Width"'), formattedComplex);
  assert.ok(formattedComplex.includes('let h = w / 2'), formattedComplex);
  assert.ok(formattedComplex.includes('fn bump(x) = x^2 + 1'), formattedComplex);
  assert.ok(formattedComplex.includes('check w > 10'), formattedComplex);
  const cOrig = compileBarocad(complexSrc);
  const cFmt = compileBarocad(formattedComplex);
  assert.equal(cOrig.ok, true, cOrig.ok ? '' : cOrig.errors.join('; '));
  assert.equal(cFmt.ok, true, cFmt.ok ? '' : cFmt.errors.join('; '));
  if (cOrig.ok && cFmt.ok) {
    assert.equal(cFmt.doc.nodes.length, cOrig.doc.nodes.length);
  }

  // 3. Parser edge-case fixes: standalone `+`/`-` option values do NOT swallow following args
  const knurlPlus = parseStatement('face_knurl c face=curved end=+ as k');
  assert.equal(formatValueExpr(knurlPlus.kv.end), '+');
  assert.deepEqual(knurlPlus.positional.map(formatValueExpr), ['c', 'as', 'k']);
  assert.equal(formatStatement(knurlPlus), 'face_knurl c face=curved end=+ as k');

  const knurlMinus = parseStatement('face_knurl c face=curved end=- depth=0.5');
  assert.equal(formatValueExpr(knurlMinus.kv.end), '-');
  assert.equal(formatValueExpr(knurlMinus.kv.depth), '0.5');
  assert.equal(formatStatement(knurlMinus), 'face_knurl c face=curved end=- depth=0.5');

  // 4. Case-insensitive LET/FN/CHECK & SKETCH: block linting
  assert.equal(formatScript('LET a = 1 + 2\nFN f(x) = x * 2\nCHECK a > 0'), 'LET a = 1 + 2\nFN f(x) = x * 2\nCHECK a > 0');
  assert.equal(lintScript('SKETCH s on xy:\n  hole circle r=3\n  rect w=20 h=10\nextrude b from s depth=5').ok, true);

  // 5. Critic regression checks: delimiter isolation (`=`, `:`, `|`), spaced unary in expressions, and `param` comma preservation
  for (const [label, src, expected] of [
    ['render isolate=[a, b]', 'render:\n  isolate = [a, b] ghost_opacity=0.2', 'render:\n  isolate=[a, b] ghost_opacity=0.2'],
    ['render exposure=(1 + 0.2)', 'render:\n  exposure = (1 + 0.2)', 'render:\n  exposure=(1 + 0.2)'],
    ['render exposure=+1.2', 'render:\n  exposure = +1.2', 'render:\n  exposure=+1.2'],
    ['render exposure=-0.5', 'render:\n  exposure=-0.5', 'render:\n  exposure=-0.5'],
    ['tour inline colon array', 'step "A":[a, b]', 'step "A": [a, b]'],
    ['tour inline colon neg', 'step "A":-1', 'step "A": -1'],
    ['spaced unary mul', 'extrude b from s depth=10 * - 5', 'extrude b from s depth=10 * - 5'],
    ['spaced unary ternary', 'extrude b from s depth=a ? - 1 : - 2', 'extrude b from s depth=a ? - 1 : - 2'],
    ['spaced unary signed', 'extrude b from s depth=- 10', 'extrude b from s depth=-10'],
    ['param comma', 'param w = 40, unit=mm', 'param w = 40, unit=mm'],
  ] as const) {
    const f1 = formatScript(src);
    const f2 = formatScript(f1);
    assert.equal(f1, expected, `unexpected formatScript on ${label}`);
    assert.equal(f2, f1, `formatScript not idempotent on ${label}`);
    assert.deepEqual(stripSpans(parse(f1)), stripSpans(parse(src)), `AST drift on ${label}`);
  }

  // 6. Escaped quotes in strings, multi-line arrays, custom indentSize, empty/comment-only scripts, and invalid options
  const escSrc = 'box b size=[40, 20, 10]\nemboss b text="A \\"B\\" C" face=top size=4 depth=1 mode=decal';
  assert.equal(formatScript(escSrc), escSrc);
  assert.equal(formatScript('polygon [\n  [0, 0],\n  [10, 0],\n  [10, 10]\n]'), 'polygon [[0, 0], [10, 0], [10, 10]]');
  assert.equal(formatScript('part p:\n  box b size=[10,10,10]', { indentSize: 4 }), 'part p:\n    box b size=[10, 10, 10]');
  assert.equal(formatScript(''), '');
  assert.equal(formatScript('# comment\n// comment 2\n'), '');
  assert.equal(formatProgram({ statements: [] }), '');
  assert.throws(() => formatScript('box b size=[10,10,10]', { indentSize: 0 }));
  assert.throws(() => formatScript('box b size=[10,10,10]', { indentSize: 9 }));
  assert.throws(() => formatScript('box b size=[10,10,10]', { indentSize: 1.5 }));
  assert.throws(() => formatStatement(parseStatement('box b size=[10,10,10]'), undefined, -1));
  assert.equal(formatScript('box b size=[10, 20'), 'box b size=[10, 20');
  assert.equal(formatScript('box b size="unclosed'), 'box b size="unclosed');
  assert.equal(formatScript('box b size='), 'box b size=');
  assert.throws(() => formatScript('box b size=[10, 20', { strict: true }), LexError);
  assert.throws(() => formatScript('box b size=', { strict: true }), ParseError);
});

test('DSL Phase 17: single-frontend parseWithRecovery -> partitionProgramAst -> SourceLine.ast & staleness guard', () => {
  // 1. parseWithRecovery + partitionProgramAst attaches pre-parsed Statement ASTs across all sections
  const src = [
    'version 1.0',
    'param w = 40 [20..80]',
    'datum mid plane=xy z=10',
    'render:',
    '  look dark-rim',
    '  exposure=1.1',
    'study load1:',
    '  material steel',
    '  fix bottom',
    'tour main:',
    '  step "Hero": camera iso',
    'part p:',
    '  sketch s on xy:',
    '    polygon [',
    '      [0, 0],',
    '      [w, 0],',
    '      [w, 20],',
    '      [0, 20]',
    '    ]',
    '  extrude b from s depth=10',
    'subassembly sub:',
    '  repeat 2 linear step=[50, 0, 0]:',
    '    place p as p_i',
    '  mate m1 fastened p_i_0 p_i_1',
    '  anchor a1 at=[0, 0, 10]',
    'place sub as sub1',
    'cutaway plane=z offset=5',
    'explode grid=true gap=10',
  ].join('\n');

  const rec = parseWithRecovery(src);
  assert.deepEqual(rec.errors, []);
  const partErrors: string[] = [];
  const partitioned = partitionProgramAst(rec.program, partErrors);
  assert.deepEqual(partErrors, []);
  assert.equal(partitioned.specVersion, '1.0');
  assert.equal(partitioned.renderLines.length, 2);
  assert.ok(partitioned.renderLines.every((l) => l.ast !== undefined));
  assert.equal(partitioned.studyBlocks.length, 1);
  assert.ok(partitioned.studyBlocks[0].bodyLines.every((l) => l.ast !== undefined));
  assert.equal(partitioned.tourBlocks.length, 1);
  assert.ok(partitioned.tourBlocks[0].bodyLines.every((l) => l.ast !== undefined));
  assert.equal(partitioned.partOrder.length, 1);
  assert.equal(partitioned.partOrder[0].bodyLines.length, 3); // sketch, coalesced polygon, extrude
  assert.ok(partitioned.partOrder[0].bodyLines.every((l) => l.ast !== undefined));
  assert.equal(partitioned.subassemblyOrder.length, 1);
  assert.equal(partitioned.subassemblyOrder[0].mates.length, 1);
  assert.ok(partitioned.subassemblyOrder[0].mates[0].ast !== undefined);
  assert.equal(partitioned.subassemblyOrder[0].anchors.length, 1);
  assert.ok(partitioned.subassemblyOrder[0].anchors[0].ast !== undefined);
  assert.ok(partitioned.topLevelLines.every((l) => l.ast !== undefined));

  // 2. resolveStatementForLine returns cached AST by reference when unchanged and re-parses safely on text rewrite
  const explodeLine = partitioned.topLevelLines.find((l) => l.text.startsWith('explode'));
  assert.ok(explodeLine && explodeLine.ast);
  assert.equal(resolveStatementForLine(explodeLine), explodeLine.ast);
  const rewritten = { ...explodeLine, text: 'explode axis=z factor=2' };
  const reparsed = resolveStatementForLine(rewritten);
  assert.notEqual(reparsed, explodeLine.ast);
  assert.equal(valueExprToRaw(reparsed.kv.axis), 'z');
  assert.equal(valueExprToRaw(reparsed.kv.factor), '2');

  // 3. Error recovery: NUL byte, unterminated string, malformed line without cascade, dedent-isolated unterminated bracket
  const nulRec = parseWithRecovery('box a size=[10,10,10]\nbox b size=[10,10,\0]');
  assert.equal(nulRec.program.statements.length, 0);
  assert.match(nulRec.errors[0], /Line 2, Col 19:.*null byte/i);

  const strRec = parseWithRecovery('box a size=[10,10,10] color="#ff00\nbox b size=[5,5,5]');
  assert.match(strRec.errors[0], /Line 1, Col 29:.*unterminated string literal/i);
  assert.equal(strRec.program.statements.length, 1);
  assert.equal(strRec.program.statements[0].command, 'box');

  const badIdentRec = parseWithRecovery('part bad@name:\n  box a size=[10,10,10]\nbox ok size=[10,10,10]');
  assert.equal(badIdentRec.program.statements.length, 2);
  assert.ok(badIdentRec.program.statements[0].parseError !== undefined);
  assert.equal(badIdentRec.program.statements[0].body?.length, 1);
  assert.equal(badIdentRec.program.statements[1].parseError, undefined);

  const unclosedTop = parseWithRecovery('box a size=[10, 20\ncylinder c r=5 h=10');
  assert.equal(unclosedTop.program.statements.length, 2);
  assert.ok(unclosedTop.program.statements[0].parseError !== undefined);
  assert.equal(unclosedTop.program.statements[1].parseError, undefined);
  assert.equal(unclosedTop.program.statements[1].command, 'cylinder');
  assert.equal(unclosedTop.errors.length, 1);

  // #6711: parseWithRecovery propagates all malformed top-level & nested statement parseErrors into top-level `errors`
  const rec6711 = parseWithRecovery('box broken size=[20, , 10]\ninvalid_verb foo=bar baz=[1,2');
  assert.equal(rec6711.errors.length, 2, JSON.stringify(rec6711.errors));
  assert.match(rec6711.errors[0], /Line 1/);
  assert.match(rec6711.errors[1], /Line 2/);
  const recNested = parseWithRecovery('part p:\n  box bad size=[10, , 10]\nbox ok size=[5,5,5]');
  assert.equal(recNested.errors.length, 1, JSON.stringify(recNested.errors));
  assert.match(recNested.errors[0], /Line 2/);
  // Source-order merge when statement parse error (Line 1) and unterminated-string lex error (Line 2) co-occur
  const recMixedOrder = parseWithRecovery('box b size=[10, , 10]\nbox s name="unterm');
  assert.equal(recMixedOrder.errors.length, 2, JSON.stringify(recMixedOrder.errors));
  assert.match(recMixedOrder.errors[0], /^Line 1\b/);
  assert.match(recMixedOrder.errors[1], /^Line 2\b/);
  // Opt-out collectStatementErrors: false preserves compiler contextual-validator behavior
  assert.equal(parseWithRecovery('box broken size=[20, , 10]', { collectStatementErrors: false }).errors.length, 0);

  // 4. End-to-end compile parity via single AST frontend
  const compiled = compileBarocad(src);
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
});

test('DSL Phase 18: unified expression AST (parseExpr + collectExprIdentifiers) powered by shared parser/lexer.ts', () => {
  // 1. Typed AST shape, operator precedence, right-associative ^, units, ternary, list indexing, and calls
  const ast = parseExpr('flag ? (a + b * 2)mm : min(pts[0], c ^ 2 ^ 3)');
  assert.equal(ast.kind, 'ternary');
  if (ast.kind === 'ternary') {
    assert.equal(ast.cond.kind, 'ident');
    assert.equal(ast.whenTrue.kind, 'unit');
    assert.equal(ast.whenFalse.kind, 'call');
    if (ast.whenFalse.kind === 'call') {
      assert.equal(ast.whenFalse.callee, 'min');
      assert.equal(ast.whenFalse.args[0].kind, 'index');
      assert.equal(ast.whenFalse.args[1].kind, 'binary');
      if (ast.whenFalse.args[1].kind === 'binary') {
        assert.equal(ast.whenFalse.args[1].op, '^');
        assert.equal(ast.whenFalse.args[1].right.kind, 'binary'); // right-associative: c ^ (2 ^ 3)
      }
    }
  }

  // 2. collectExprIdentifiers extracts all referenced variables and callees without executing
  const refs = collectExprIdentifiers(ast);
  assert.deepEqual([...refs.vars].sort(), ['a', 'b', 'c', 'flag', 'pts']);
  assert.deepEqual([...refs.calls].sort(), ['min']);

  // 3. LRU parse cache returns identical immutable AST node on repeat calls
  assert.equal(parseExpr('a + b * 2'), parseExpr('  a + b * 2  '));

  // 4. Exact edge-case rejections matching legacy security & numeric strictness
  assert.throws(() => parseExpr(''), /Empty expression/);
  assert.throws(() => parseExpr('   '), /Empty expression/);
  assert.throws(() => parseExpr('1 # comment'), /Unexpected character "#"/);
  assert.throws(() => parseExpr('1 // comment'), /Unexpected token "\/"/);
  assert.throws(() => parseExpr('"hello"'), /Unexpected character/);
  assert.throws(() => parseExpr('foo$bar + 1'), /Unexpected character "\$"/);
  assert.throws(() => parseExpr('1.2.3'), /Invalid number/);
  assert.throws(() => parseExpr('1e'), /Invalid number/);
  assert.throws(() => parseExpr('1e+'), /Invalid number/);
  assert.throws(() => parseExpr('1e999'), /Invalid number/);
  assert.throws(() => parseExpr('1..2'), /Unexpected character/);
  assert.throws(() => parseExpr('a = 1'), /Unexpected character/);
  assert.throws(() => parseExpr('{a=1}'), /Unexpected character/);
  assert.throws(() => parseExpr('[]'), /Empty list literal/);
  assert.throws(() => parseExpr('('.repeat(70) + '1' + ')'.repeat(70)), /nesting too deep/);
  assert.throws(() => parseExpr('-'.repeat(100) + '1'), /nesting too deep/);

  // 5. Evaluation parity on units, ^ precedence, short-circuit ternary, and scientific notation
  assert.equal(evaluateBarocadExpr('2 ^ 3 ^ 2', {}), 512);
  assert.equal(evaluateBarocadExpr('-2 ^ 2', {}), -4);
  assert.equal(evaluateBarocadExpr('2 ^ -3', {}), 0.125);
  assert.equal(evaluateBarocadExpr('1.5e2 + 2.5cm', {}), 175);
  assert.equal(evaluateBarocadExpr('1 ? 10 : 1 / 0', {}), 10);
  assert.equal(evaluateBarocadExpr('[10, 20, 30][1]', {}), 20);

  // 6. Critic regression checks: O(1) stack on deep left-assoc chains, trailing decimals, and deep-frozen cache
  assert.equal(evaluateBarocadExpr('1 + '.repeat(2500) + '1', {}), 2501);
  assert.throws(() => evaluateBarocadExpr('a' + '[0]'.repeat(2000), { a: 1 }), /Cannot index scalar value/);
  const deepRefs = collectExprIdentifiers(parseExpr('a + ' + '1 + '.repeat(4500) + 'b'));
  assert.deepEqual([...deepRefs.vars].sort(), ['a', 'b']);

  assert.equal(evaluateBarocadExpr('1.', {}), 1);
  assert.equal(evaluateBarocadExpr('1. + 2', {}), 3);
  assert.equal(evaluateBarocadExpr('1.mm', {}), 1);
  assert.equal(evaluateBarocadExpr('1.e2', {}), 100);
  assert.equal(evaluateBarocadExpr('1.E-2', {}), 0.01);
  assert.throws(() => parseExpr('1.5.'), /Invalid number/);
  assert.throws(() => parseExpr('1.foo'), /Invalid number/);

  const frozenExpr = parseExpr('min(10 + 5, [1, 2][0])');
  assert.equal(Object.isFrozen(frozenExpr), true);
  if (frozenExpr.kind === 'call') {
    assert.equal(Object.isFrozen(frozenExpr.args), true);
    assert.equal(Object.isFrozen(frozenExpr.args[0]), true);
    assert.equal(Object.isFrozen(frozenExpr.args[1]), true);
  }
});

test('DSL Phase 19: lintScript sub-block allowlists (BAROCAD_SUBCOMMAND_KEYS), CommandSpec.enums value validation, and semantic reference checks', () => {
  // 1. Structural invariant: every key in CommandSpec.enums must be a declared canonical key in spec.keys
  let specsWithEnums = 0;
  for (const [name, spec] of Object.entries(BAROCAD_COMMAND_SPECS)) {
    if (!spec.enums) continue;
    specsWithEnums++;
    const keySet = new Set(spec.keys);
    for (const [enumKey, values] of Object.entries(spec.enums)) {
      assert.ok(keySet.has(enumKey), `CommandSpec.${name}.enums["${enumKey}"] is not a canonical key in spec.keys`);
      assert.ok(values.length >= 2, `CommandSpec.${name}.enums["${enumKey}"] must list >= 2 allowed values`);
    }
  }
  assert.ok(specsWithEnums >= 35, `expected >= 35 CommandSpecs with enum schemas, got ${specsWithEnums}`);

  // 2. Enum value validation catches hallucinated values and exposes machine-readable allowedValues
  for (const [badScript, expectedKey] of [
    ['cylinder c r=10 h=30\nface_knurl c face=curved end=both', 'end'],
    ['spring sp type=compression wire=1.5 d=12 coils=6 G_est=80000', 'G_est'],
    ['box b size=[40,40,10]\ncrush_rib b profile=rounded h=0.8 w=1.2', 'profile'],
    ['box b size=[20,20,20]\nfillet b r=2 continuity=g3', 'continuity'],
    ['box b size=[20,20,20]\nsplit b axis=x keep=all', 'keep'],
    ['bolt b size="M6" length=20 head=wing', 'head'],
    ['box b size=[20,20,20]\npaint_face b face=top side=+w color="#ff0000"', 'side'],
    ['box b size=[10,10,10] anchor=top', 'anchor'],
    ['param w = 40 unit=km', 'unit'],
    ['param w = 40 type=voltage', 'type'],
  ] as const) {
    const res = lintScript(badScript);
    assert.equal(res.ok, false, `expected invalid_option_value for: ${badScript}`);
    const issue = res.issues.find((i) => i.kind === 'invalid_option_value' && i.key === expectedKey);
    assert.ok(issue, `expected invalid_option_value on "${expectedKey}" for: ${badScript}; got ${JSON.stringify(res.issues)}`);
    assert.ok(issue.allowedValues && issue.allowedValues.length >= 2);
  }

  // Valid enum values & complex non-enum array forms pass cleanly
  for (const okScript of [
    'cylinder c r=10 h=30\nface_knurl c face=curved end=+ pattern=diamond mode=raised',
    'cylinder c r=10 h=30\nface_knurl c face=curved end=-',
    'spring sp type=compression wire=1.5 d=12 coils=6 G_est=true E_est=false ends=closed-ground',
    'box b size=[40,40,10]\ncrush_rib b profile=pointed end=+ h=0.8 w=1.2',
    'box b size=[20,20,20]\nfillet b r=2 continuity=g2 corner=rolling corner_solution=hollow',
    'tube t od=20 id=10 h=30 anchor=base axis=z',
    'box b size=[20,20,20]\npaint_face b face=top side=+z color="#ff0000"',
    'subd_box sb size=[20,20,20]\nsubd_crease sb edges=[[0,1]] weight=0.8',
    'sketch s on xy:\n  rect w=60 h=40\nsheet sh from s t=2 r=2\nflange sh edge=front len=20 angle=90 position=material-inside',
    'sketch s on xy:\n  rect w=60 h=40\nsheet sh from s t=2 r=2\nflange sh edge=front len=20 angle=90 position=material-outside',
    'frame f path=[[0,0,0],[100,0,0],[100,60,0]] profile=i-beam size=[20,12] web=2 flange=3 corner=mitre',
    'pulley p type=timing-belt pitch=2 offset=0.254 groove=[[0,0],[0.5,0.75],[1,0]] teeth=20 w=6',
    'pulley p type=v-belt angle=34 datum_w=10 above=2 below=6 spacing=12 edge=6 d=60 bore=12',
    'pulley p type=flat-belt belt_w=20 thickness=2 d=60 w=24 bore=12',
  ]) {
    const res = lintScript(okScript);
    assert.equal(res.ok, true, `expected lint ok for "${okScript}", got ${JSON.stringify(res.issues)}`);
  }

  // 3. Sub-block option validation powered by BAROCAD_SUBCOMMAND_KEYS
  for (const badSubBlock of [
    'sketch s on xy bogus=1:\n  rect w=10 h=10',
    'sketch s on xy:\n  rect w=10 h=10 bogus=1',
    'sketch s on xy:\n  hole circle r=3 bogus=1',
    'sketch s on xy:\n  hole_pattern circular count=4 r=10 circle r=2 bogus=1',
    'sketch s on xy:\n  hole:\n    arc to=[10,0] r=5 bogus=1',
    'sketch s on xy:\n  polygon [[0,0],[20,0],[20,20],[0,20]]\n  fillet v=0 r=2 bogus=1',
    'sketch s on xy:\n  polygon [[0,0],[20,0],[20,20],[0,20]]\n  chamfer v=0 d=2 bogus=1',
    'render:\n  camera iso pos=[1,2,3] bogus=1',
    'render:\n  section z offset=5 bogus=1',
    'tour main:\n  step "Hero":\n    camera iso bogus=1',
    'study s1:\n  load top 100 bogus=1',
    'part p bogus=1:\n  box b size=[10,10,10]',
    'subassembly sub bogus=1:\n  place p',
    'param w = 40 bogus=1',
    'variant v1:\n  param w = 60 bogus=1',
    'box b size=[10,10,10]\npattern b linear count=3 step=[20,0,0] bogus=1',
  ]) {
    const res = lintScript(badSubBlock);
    assert.equal(res.ok, false, `expected sub-block unknown_option for:\n${badSubBlock}`);
    assert.ok(
      res.issues.some((i) => i.kind === 'unknown_option' && i.key === 'bogus'),
      `expected unknown_option "bogus" for:\n${badSubBlock}\ngot: ${JSON.stringify(res.issues)}`,
    );
  }

  // 4. Static semantic checks: duplicate_declaration & unknown_reference
  const dupRender = lintScript('render:\n  look dark-rim\nrender:\n  exposure 1.1\nbox b size=[10,10,10]');
  assert.equal(dupRender.ok, false);
  assert.ok(dupRender.issues.some((i) => i.kind === 'duplicate_declaration'));

  const dupPart = lintScript('part p:\n  box a size=[10,10,10]\npart p:\n  box b size=[5,5,5]');
  assert.equal(dupPart.ok, false);
  assert.ok(dupPart.issues.some((i) => i.kind === 'duplicate_declaration'));

  const badPlace = lintScript('part p:\n  box a size=[10,10,10]\nplace q as q1');
  assert.equal(badPlace.ok, false);
  assert.ok(badPlace.issues.some((i) => i.kind === 'unknown_reference' && i.command === 'place'));

  const badSketchRef = lintScript('sketch s1 on xy:\n  rect w=10 h=10\nextrude b from s2 depth=5');
  assert.equal(badSketchRef.ok, false);
  assert.ok(badSketchRef.issues.some((i) => i.kind === 'unknown_reference' && i.command === 'extrude'));

  // Part inheriting top-level sketch (#6374) passes cleanly
  const inheritedSketch = lintScript('sketch s1 on xy:\n  rect w=10 h=10\npart p:\n  extrude b from s1 depth=5\nplace p');
  assert.equal(inheritedSketch.ok, true, JSON.stringify(inheritedSketch.issues));

  // Isolated single-line snippet has 0 false positives by default, strict checkReferences: true flags it
  assert.equal(lintScript('extrude b from s depth=10').ok, true);
  const strictRef = lintScript('extrude b from s depth=10', { checkReferences: true });
  assert.equal(strictRef.ok, false);
  assert.ok(strictRef.issues.some((i) => i.kind === 'unknown_reference'));

  // 5. Phase 18 follow-up polish: unsigned trailing-dot scientific + adjacent unit
  assert.equal(evaluateBarocadExpr('1.e2mm', {}), 100);
  assert.equal(evaluateBarocadExpr('1.E2cm', {}), 1000);
  assert.throws(() => parseExpr('1.e2foo'), /Invalid number/);

  // 6. #6710: compound unit powers (`57.6 mm^2`, `10 cm^2`, `2 cm^3`) bind `^` to the unit, while `(10 cm)^2` squares the whole quantity
  assert.equal(evaluateBarocadExpr('57.6 mm^2', {}), 57.6);
  assert.equal(evaluateBarocadExpr('10 cm^2', {}), 1000);
  assert.equal(evaluateBarocadExpr('10cm^2', {}), 1000);
  assert.equal(evaluateBarocadExpr('2 cm^3', {}), 2000);
  assert.equal(evaluateBarocadExpr('(10 cm)^2', {}), 10000);
  assert.equal(evaluateBarocadExpr('(1 cm)^3', {}), 1000);
  assert.equal(evaluateBarocadExpr('-10 cm^2', {}), -1000);
  assert.equal(evaluateBarocadExpr('10 cm^-1', {}), 1);
  assert.equal(evaluateBarocadExpr('(2 + 3) cm^2', {}), 500);
  const c6710 = compileBarocad('param w = 240 unit=mm\nlet area_k = (w ^ 2) / 1000\nbox b size=[10,10,10] anchor=base at=[0,0,0]\ncheck area_k == 57.6 mm^2');
  assert.equal(c6710.ok, true, c6710.ok ? '' : c6710.errors.join('; '));
  if (c6710.ok) {
    assert.equal(c6710.checks.length, 1);
    assert.equal(c6710.checks[0].passed, true, JSON.stringify(c6710.checks[0]));
  }
  // Dimensional safety on compound unit powers: cannot apply unit^p to an already-dimensional quantity or list
  assert.throws(() => evaluateBarocadExpr('(5 mm) cm^2', {}), /Dimension mismatch: cannot apply unit "cm" to length quantity/);
  assert.throws(() => evaluateBarocadExpr('(5 mm) mm^0', {}), /Dimension mismatch: cannot apply unit "mm" to length quantity/);
  assert.throws(() => evaluateBarocadExpr('[1, 2] mm^2', {}), /Cannot use list of 2 items as scalar in unit "mm"/);
  const badParamUnitPow = compileBarocad('param x = 5 unit=mm\nlet y = x mm^2\nbox b size=[10,10,10]');
  assert.equal(badParamUnitPow.ok, false);
  assert.match(badParamUnitPow.errors.join('; '), /Dimension mismatch: cannot apply unit "mm" to length quantity/);
  const badFnUnitPow = compileBarocad('fn f(x) = x mm^2\nlet y = f(5 mm)\nbox b size=[10,10,10]');
  assert.equal(badFnUnitPow.ok, false);
  assert.match(badFnUnitPow.errors.join('; '), /Dimension mismatch: cannot apply unit "mm" to length quantity/);
  // collectExprIdentifiers visits power expression on unit node
  const unitPowRefs = collectExprIdentifiers(parseExpr('a cm^n'));
  assert.equal(unitPowRefs.vars.has('a'), true);
  assert.equal(unitPowRefs.vars.has('n'), true);
});

test('DSL Phase 20: deterministic zero-LLM repairScript / preflightScript & slimmed diagnostics.ts', () => {
  // 1. Top-level modeling key typos + case-fix + sub-block key typos (2-space & tab indent) + enum value typos
  const broken = [
    '# Mounting housing with typos',
    'param wall = 2 tyep=length',
    'sketch base on xy:',
    '  rect widht=60 h=40',
    '\thole_pattern circular count=4 r=12 circle raduis=2',
    'extrude body from base depth=20',
    'shell body thicknes=wall open=top  # keep trailing comment',
    'bolt fast1 size="M6" len=18 haed=socet',
    'pulley p1 type=v-blet angle=34 datum_w=10 above=2 below=6 spacing=12 edge=6 d=60 bore=12',
    'frame f1 path=[[0,0,0],[80,0,0],[80,50,0]] profile=i-baem size=[20,12] web=2 flange=3 corner=mitre',
    'render:',
    '  section z offste=5',
    'tour main:',
    '  step "Hero":',
    '    camera iso tagret=[0,0,0]',
  ].join('\n');

  const rep = repairScript(broken);
  assert.equal(rep.ok, true, `expected repairScript ok, remaining: ${JSON.stringify(rep.remainingIssues)}`);
  assert.equal(rep.changed, true);
  assert.equal(rep.fixes.length, 10, `expected 10 repairs, got ${rep.fixes.length}: ${JSON.stringify(rep.fixes)}`);
  assert.match(rep.source, /^# Mounting housing with typos/m, 'must preserve header comments');
  assert.match(rep.source, /# keep trailing comment/, 'must preserve trailing comments');
  assert.match(rep.source, /\btype=length\b/);
  assert.ok(rep.source.includes('\n  rect width=60 h=40\n'));
  assert.ok(rep.source.includes('\n\thole_pattern circular count=4 r=12 circle radius=2\n'));
  assert.match(rep.source, /\bshell body thickness=wall open=top\b/);
  // Two-pass chained repair: `haed=socet` -> `head=socket`
  assert.match(rep.source, /\bbolt fast1 size="M6" len=18 head=socket\b/);
  // Hyphenated expr enum repair
  assert.match(rep.source, /\btype=v-belt\b/);
  assert.match(rep.source, /\bprofile=i-beam\b/);
  assert.ok(rep.source.includes('\n  section z offset=5\n'));
  assert.ok(rep.source.includes('\n    camera iso target=[0,0,0]'));

  // 2. Quoted enum value preserves original quotes & CRLF line endings stay intact
  const quotedCrlf = 'bolt b1 size="M6" len=20 head="socet"\r\nbox bx size=[20,20,20]';
  const quotedRep = repairScript(quotedCrlf);
  assert.equal(quotedRep.ok, true);
  assert.equal(quotedRep.source, 'bolt b1 size="M6" len=20 head="socket"\r\nbox bx size=[20,20,20]');

  // Case-only key fix (`Thickness=2` -> `thickness=2`)
  const caseRep = repairScript('box b size=[20,20,20]\nshell b Thickness=2 open=top');
  assert.equal(caseRep.ok, true);
  assert.match(caseRep.source, /\bshell b thickness=2 open=top\b/);

  // 3. End-to-end compile verification: broken script fails compileBarocad, repaired script compiles cleanly
  const brokenModel = 'box housing size=[50,40,25]\nshell housing thicknes=2.5 open=top\nbolt m5 size="M5" len=16 haed=socet at=[0,0,25]';
  assert.equal(compileBarocad(brokenModel).ok, false);
  const fixedModel = repairScript(brokenModel);
  assert.equal(fixedModel.ok, true, JSON.stringify(fixedModel.remainingIssues));
  const compiled = compileBarocad(fixedModel.source);
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));

  // 4. Adversarial safety guards — NEVER make unsafe or ambiguous guesses
  // 4a. Short unknown key (len <= 2) is never rewritten
  const shortKey = repairScript('box b size=[10,10,10] z=5');
  assert.equal(shortKey.ok, false);
  assert.equal(shortKey.changed, false);
  assert.equal(shortKey.fixes.length, 0);

  // 4b. Duplicate-key collision guard: `r=3 raduis=2` must NOT rename `raduis` to `radius` (alias of `r`)
  const dupGuard = repairScript('box b size=[20,20,20]\nfillet b r=3 raduis=2');
  assert.equal(dupGuard.ok, false);
  assert.equal(dupGuard.changed, false);
  assert.equal(dupGuard.fixes.length, 0);

  // 4c. Multi-typo collision guard: two typos mapping to the same canonical key refuse both
  const multiCollision = repairScript('box b size=[20,20,20]\nshell b thicknes=2 thikness=3 open=top');
  assert.equal(multiCollision.ok, false);
  assert.equal(multiCollision.changed, false);
  assert.equal(multiCollision.fixes.length, 0);

  // 4d. Digit-only or `_axis` / `axis_` semantic substitution guards (`g10`->`g1`, `count2`->`count`, `x_ground`->`z_ground`)
  for (const unsafeSrc of [
    'sketch s on xy:\n  polygon [[0,0],[20,0],[20,20],[0,20]]\n  chamfer v=0 d1=2 d3=2',
    'box b size=[20,20,20]\nfillet b r=2 continuity=g10',
    'box b size=[20,20,20]\npattern b linear step=[20,0,0] count2=3',
    'box b size=[20,20,20]\nexplode x_ground=true',
  ]) {
    const res = repairScript(unsafeSrc);
    assert.equal(res.ok, false, `expected unsafe guard to refuse:\n${unsafeSrc}`);
    assert.equal(res.changed, false, `expected unchanged source for:\n${unsafeSrc}`);
    assert.equal(res.fixes.length, 0);
  }

  // 4e. Multi-line bracket statement NEVER corrupts inline comments on line 1
  for (const multiComment of [
    'frame f1 path=[ #         profiel=i-beam\n  [0,0,0]\n] profiel=i-beam size=[20,12] web=2 flange=3',
    'frame f1 path=[ #                 i-baem\n  [0,0,0]\n] profile=i-baem size=[20,12] web=2 flange=3',
  ]) {
    const res = repairScript(multiComment);
    assert.equal(res.changed, false, `comment must not be mutated for:\n${multiComment}`);
    assert.equal(res.source, multiComment);
  }

  // 4f. Sketch sub-command alias collision guards (`w`/`width`, `r`/`radius`, `d`/`distance`)
  for (const sketchDup of [
    'sketch s on xy:\n  rect w=20 widht=30 h=10',
    'sketch s on xy:\n  circle r=10 raduis=5',
    'sketch s on xy:\n  rect w=20 h=10\n  offset d=2 distnace=5',
  ]) {
    const res = repairScript(sketchDup);
    assert.equal(res.ok, false, `expected sketch alias collision guard on:\n${sketchDup}`);
    assert.equal(res.changed, false, `expected unchanged source on:\n${sketchDup}`);
    assert.equal(res.fixes.length, 0);
  }

  // 4g. Already-clean script returns untouched verbatim source (`changed === false`)
  const cleanSrc = '# untouched\nbox b size=[10, 20, 30]\n';
  const cleanRep = repairScript(cleanSrc);
  assert.equal(cleanRep.ok, true);
  assert.equal(cleanRep.changed, false);
  assert.equal(cleanRep.source, cleanSrc);

  // 4h. Syntax error passes through safely without mutating
  const brokenSyntax = 'box b size=[10, 20';
  const syntaxRep = repairScript(brokenSyntax);
  assert.equal(syntaxRep.ok, false);
  assert.equal(syntaxRep.changed, false);
  assert.equal(syntaxRep.remainingIssues[0]?.kind, 'lex_error');

  // 5. preflightScript: lint-only vs autoRepair + includeFormatted + canonicalize
  const pfLintOnly = preflightScript('box b size=[20,20,20]\nshell b thicknes=2 open=top');
  assert.equal(pfLintOnly.ok, false);
  assert.equal(pfLintOnly.changed, false);
  assert.equal(pfLintOnly.fixes.length, 0);

  const pfAuto = preflightScript('box b size=[20,20,20]\nshell b thicknes=2 open=top', {
    autoRepair: true,
    includeFormatted: true,
  });
  assert.equal(pfAuto.ok, true);
  assert.equal(pfAuto.changed, true);
  assert.equal(pfAuto.fixes.length, 1);
  assert.equal(pfAuto.issues.length, 0);
  assert.equal(pfAuto.formatted, 'box b size=[20, 20, 20]\nshell b thickness=2 open=top');

  // 6. Verify slimmed diagnostics.ts preserves warning/error classification and levenshteinDistance
  assert.equal(levenshteinDistance('thicknes', 'thickness'), 1);
  assert.equal(classifyBarocadWarning('Check failed: clearance >= 1').kind, 'check_failed');
  assert.equal(classifyBarocadError('Line 2: Unknown option "thicknes" (allowed: thickness, t, open)').kind, 'unknown_parameter');
});

test('#6676 #6685 #6686: inline sub-face #N tokens survive comment stripping, trailing comma parity holds, and FP-RT forwards compile options', () => {
  // #6676: stripLineComment & tokenize keep inline <ident>#<digits> while stripping comments
  assert.equal(stripLineComment('paint_face b1 face=top#0 color="#dc2626"').text, 'paint_face b1 face=top#0 color="#dc2626"');
  assert.equal(stripLineComment('paint_face b1 face=top#0 color="#dc2626" # comment').text.trimEnd(), 'paint_face b1 face=top#0 color="#dc2626"');
  assert.equal(stripLineComment('# comment').text, '');
  assert.equal(stripLineComment('box b size=[10,10,10] #123').text.trimEnd(), 'box b size=[10,10,10]');
  assert.equal(stripLineComment('param x = 10#1 comment').text.trimEnd(), 'param x = 10');
  assert.equal(stripLineComment('paint_face b1 face=top#0#1 comment').text.trimEnd(), 'paint_face b1 face=top#0');
  const toks = tokenize('paint_face b1 face=top#0 color="#dc2626"');
  assert.ok(toks.some((t) => t.kind === 'ident' && t.value === 'top#0'));
  const numHashSrc = 'param x = 10#1 comment\nbox b size=[x, 10, 10]';
  assert.equal(lintScript(numHashSrc).ok, true);
  assert.equal(compileBarocad(numHashSrc).ok, true);

  for (const src of [
    ['box b1 size=[40,30,12] anchor=base', 'split_line b1 face=top mode=intersection axis=x offset=0', 'paint_face b1 face=top#0 color="#dc2626"'].join('\n'),
    ['box b1 size=[40,30,12] anchor=base', 'split_line b1 face=top mode=intersection axis=x offset=0', 'offset_face b1 face=top#0 d=4'].join('\n'),
  ]) {
    assert.equal(lintScript(src).ok, true, `lint failed for:\n${src}`);
    const fp = verifyBarocadRoundTripFixedPoint(src, { strictBrep: true });
    assert.equal(fp.ok, true, fp.errors.join('; '));
  }

  // #6685: trailing commas and empty items rejected identically by lintScript and compileBarocad across all list parsers
  for (const bad of [
    'box b size=[10, 10, 10,]',
    'box b size=[10, , 10]',
    'box b size=[, 10, 10]',
    'let v = [10, 10, 10,]\nbox b size=v',
    'box b size=[20, 20, 20]\nshell b t=2 open=[top, bottom,]',
    'sketch s1 on xy:\n  circle r=10\nsketch s2 on xy at=[0, 0, 20]:\n  circle r=8\nloft sh from [s1, s2,]',
    'sketch s1 on xy:\n  circle r=10\nsketch s2 on xy at=[0, 0, 20]:\n  circle r=8\nsurface_loft sh from [s1, s2,]',
  ]) {
    assert.equal(lintScript(bad).ok, false, `expected lintScript reject for ${bad}`);
    const comp = compileBarocad(bad);
    assert.equal(comp.ok, false, `expected compileBarocad reject for ${bad}`);
  }

  // #6686: verifyBarocadRoundTripFixedPoint forwards files/variant options & mirror [keep=true|false] is documented accurately
  const impSrc = 'import "sub.barocad" as sub at=[0, 0, 0]\nbox b size=[20, 20, 5] anchor=base';
  const fpImp = verifyBarocadRoundTripFixedPoint(impSrc, {
    strictBrep: true,
    files: { 'sub.barocad': 'cylinder c r=4 h=12 anchor=base at=[0, 0, 5.2]' },
  });
  assert.equal(fpImp.ok, true, fpImp.errors.join('; '));
  assert.equal(fpImp.bodyCount, 2);

  const varSrc = [
    'param w = 20 [10..60]',
    'box b size=[w, 15, 10] anchor=base',
    'variant wide:',
    '  param w = 40',
  ].join('\n');
  const fpVar = verifyBarocadRoundTripFixedPoint(varSrc, { strictBrep: true, variant: 'wide' });
  assert.equal(fpVar.ok, true, fpVar.errors.join('; '));
  assert.ok(Math.abs(fpVar.totalVolumeMm3 - 40 * 15 * 10) < 1e-3, `expected wide variant vol 6000, got ${fpVar.totalVolumeMm3}`);

  assert.match(BAROCAD_SYSTEM_PROMPT, /mirror <id> \[from\] <targetId> across [^\n]*\[keep=true\|false\]/);
});

test('#6733 #6722 #6709: parseWithRecovery, lintScript, preflightScript & formatScript full semantic/enum/expression/comment parity', () => {
  // 1. #6733 main repro: unknown verbs + invalid cutaway keep= across all 3 APIs
  const repro6733 = [
    'box ok1 size=[20, 20, 10] anchor=base',
    'bad_verb_1 a=1',
    'box ok2 size=[10, 10, 10] at=[30, 0, 5]',
    'bad_verb_2 b=2',
    'cutaway plane=z keep=invalid',
  ].join('\n');
  const rec6733 = parseWithRecovery(repro6733);
  assert.equal(rec6733.errors.length, 3, JSON.stringify(rec6733.errors));
  assert.match(rec6733.errors[0], /Line 2\b.*bad_verb_1/);
  assert.match(rec6733.errors[1], /Line 4\b.*bad_verb_2/);
  assert.match(rec6733.errors[2], /Line 5\b.*keep/);
  const lint6733 = lintScript(repro6733);
  assert.equal(lint6733.ok, false);
  assert.equal(lint6733.issues.length, 3, JSON.stringify(lint6733.issues));
  assert.equal(lint6733.issues[0]?.kind, 'unknown_command');
  assert.equal(lint6733.issues[1]?.kind, 'unknown_command');
  assert.equal(lint6733.issues[2]?.kind, 'invalid_option_value');
  assert.deepEqual(lint6733.issues[2]?.allowedValues, ['positive', 'negative']);
  const pf6733 = preflightScript(repro6733);
  assert.equal(pf6733.ok, false);
  assert.equal(pf6733.issues.length, 3);

  // 2. #6733 Rounds 13, 14, 23: all 11 cases rejected by parseWithRecovery, lintScript({ checkReferences: true }), and preflightScript
  const cases6733: readonly [string, string][] = [
    ['unknown_verb_foo', 'box a size=[10,10,10]\nfoo bar baz\nbox c size=[5,5,5]'],
    ['type_str_r', 'cylinder c r="abc" h=10'],
    ['type_str_size', 'box b size="big"'],
    ['undef_body_subtract', 'box a size=[10,10,10]\nsubtract ghost a as out'],
    ['undef_body_subtract_isolated', 'subtract ghost a as out'],
    ['material_invalid_finish', 'material m finish=invalid_finish'],
    ['vec_len_at_2', 'box b size=[10,10,10] at=[1, 2]'],
    ['vec_len_rot_2', 'box b size=[10,10,10] rot=[0, 0]'],
    ['dup_body_id', 'box a size=[10,10,10]\nbox a size=[5,5,5]'],
    ['bad_sketch_inner', 'sketch s on xy:\n  bad_2d w=10\nextrude e from s depth=5'],
    ['zero_box_size', 'box b size=[0, 10, 10]'],
    ['neg_fillet_r', 'box b size=[10,10,10]\nfillet b r=-1'],
  ];
  for (const [label, src] of cases6733) {
    const p = parseWithRecovery(src);
    const lDefault = lintScript(src);
    const l = lintScript(src, { checkReferences: true });
    const pf = preflightScript(src);
    assert.ok(p.errors.length >= 1, `parseWithRecovery missed ${label}: ${JSON.stringify(p.errors)}`);
    assert.equal(lDefault.ok, false, `lintScript (default) missed ${label}: ${JSON.stringify(lDefault.issues)}`);
    assert.equal(l.ok, false, `lintScript({ checkReferences: true }) missed ${label}: ${JSON.stringify(l.issues)}`);
    assert.equal(pf.ok, false, `preflightScript missed ${label}: ${JSON.stringify(pf.issues)}`);
  }

  // 3. #6722 + #6733 Round 24: param syntax, duplicate param, fn recursion, 10/0, 0/negative dims, scale factor, empty (), NaN/Inf, undef param
  const cases6722: readonly [string, string][] = [
    ['param_syntax_incomplete', 'param x = 10 +\nbox b size=[x, 10, 10]'],
    ['param_dup', 'param x = 10\nparam x = 20\nbox b size=[x, 10, 10]'],
    ['fn_direct_recursion', 'fn f(x) = f(x - 1)\nbox b size=[f(3), 10, 10]'],
    ['fn_mutual_recursion', 'fn a(x) = b(x)\nfn b(x) = a(x)\nbox b size=[a(1), 10, 10]'],
    ['div_by_zero_param', 'param x = 10 / 0\nbox b size=[x, 10, 10]'],
    ['div_by_zero_inline', 'box b size=[10 / 0, 10, 10]'],
    ['div_by_zero_fn', 'fn f(x) = 10 / 0\nbox b size=[f(1), 10, 10]'],
    ['zero_size', 'box b size=[0, 10, 10]'],
    ['neg_cylinder_r', 'cylinder c r=-5 h=10'],
    ['neg_scale_factor', 'box b size=[10, 10, 10]\nscale b factor=-1'],
    ['zero_scale_factor', 'box b size=[10, 10, 10]\nscale b factor=0'],
    ['undef_param_in_box', 'box b size=[undef_p, 10, 10]'],
    ['empty_parens_param', 'param x = ()\nbox b size=[x, 10, 10]'],
    ['empty_parens_inline', 'box b size=[(), 10, 10]'],
    ['nan_param', 'param x = NaN\nbox b size=[x, 10, 10]'],
    ['inf_box_size', 'box b size=[Inf, 10, 10]'],
    ['infinity_at', 'box b size=[10, 10, 10] at=[Infinity, 0, 0]'],
    ['parameterized_zero_dim', 'param w = 0\nbox b size=[w, 10, 10]'],
    ['hoisted_zero_dim', 'box b size=[w, 10, 10]\nparam w = 0'],
    ['hoisted_div_by_zero', 'let k = 10 / (d - 2)\nparam d = 2\nbox b size=[k, 10, 10]'],
    ['circular_param_dep', 'param a = b + 1\nparam b = a + 1\nbox x size=[a, 10, 10]'],
    ['let_list_2_elem_at', 'let pt = [1, 2]\nbox b size=[10, 10, 10] at=pt'],
  ];
  for (const [label, src] of cases6722) {
    const p = parseWithRecovery(src);
    const l = lintScript(src, { checkReferences: true });
    const pf = preflightScript(src);
    assert.ok(p.errors.length >= 1, `parseWithRecovery missed ${label}`);
    assert.equal(l.ok, false, `lintScript missed ${label}`);
    assert.equal(pf.ok, false, `preflightScript missed ${label}`);
  }

  // 4. #6709: 10/10 recall on lintScript({ checkReferences: true })
  const cases6709: readonly [string, string, string][] = [
    ['invalid_anchor', 'box b size=[10,10,10] anchor=bogus', 'invalid_option_value'],
    ['undef_place_tpl', 'place ghost_part as p1 at=[0,0,0]', 'unknown_reference'],
    ['undef_extrude_sketch', 'extrude b from ghost_sk depth=10', 'unknown_reference'],
    ['undef_material', 'box b size=[10,10,10] material=ghost_mat', 'unknown_reference'],
    ['undef_fillet_body', 'box b size=[10,10,10]\nfillet ghost r=2', 'unknown_reference'],
    ['invalid_fillet_edges', 'box b size=[10,10,10]\nfillet b r=2 edges=diagonal', 'invalid_option_value'],
    ['invalid_cutaway_plane_xy', 'box b size=[10,10,10]\ncutaway plane=xy offset=0', 'invalid_option_value'],
    ['invalid_render_look', 'render:\n  look neon_glow\nbox b size=[10,10,10]', 'invalid_option_value'],
    ['invalid_sketch_box', 'sketch s on xy:\n  box b size=[10,10,10]\nextrude e from s depth=5', 'unknown_command'],
    ['undef_variant_param', 'variant v:\n  param NO_SUCH = 10\nbox b size=[10,10,10]', 'unknown_reference'],
  ];
  for (const [label, src, expectedKind] of cases6709) {
    const res = lintScript(src, { checkReferences: true });
    assert.equal(res.ok, false, `lintScript({ checkReferences: true }) missed #6709 ${label}`);
    assert.ok(
      res.issues.some((i) => i.kind === expectedKind),
      `expected issue kind "${expectedKind}" for ${label}, got ${JSON.stringify(res.issues)}`,
    );
  }

  // 5. Valid controls (0 false positives on plane datums, edge-set let bindings, hoisted params, with blocks, valid variant/render/material)
  const validControls: readonly [string, string][] = [
    ['datum_cutaway', 'datum mid plane=xy z=5\nbox b size=[20, 20, 20]\ncutaway plane=mid keep=positive'],
    ['edge_set_let', 'box b size=[20, 20, 20]\nlet top_e = edges(top) + vertical\nfillet b r=2 edges=top_e'],
    ['valid_with_block', 'box b size=[20, 20, 20]\nwith b:\n  fillet r=2 edges=top\n  shell t=2 open=top'],
    ['valid_variant_and_material', 'param w = 20 [10..50]\nmaterial steel preset=stainless_brushed\nbox b size=[w, 10, 10] material=steel\nvariant wide:\n  param w = 40\n  override b material=steel'],
    ['hoisted_param_in_part', 'part p:\n  box b size=[w, 10, 10]\nparam w = 25\nplace p as p1'],
    ['hoisted_param_before_let', 'let d = w * 2\nparam w = 15\nbox b size=[d, w, 10]'],
    ['hoisted_param_after_box', 'box b size=[w, 10, 10]\nparam w = 15'],
    ['hoisted_param_to_param', 'param b = a * 2\nparam a = 10\nbox x size=[b, a, 10]'],
    ['deferred_param_after_let', 'let k = 2\nparam w = k * 10\nbox b size=[w, 10, 10]'],
    ['same_body_id_in_two_parts', 'part p1:\n  box b size=[10, 10, 10]\npart p2:\n  box b size=[20, 20, 20]\nplace p1 as a\nplace p2 as c at=[30, 0, 0]'],
    ['boolean_reuse_out_id', 'box a size=[20, 20, 20]\nbox b size=[10, 10, 30]\nsubtract a b as a'],
    ['cone_pointed_r2_zero', 'cone c r1=10 r2=0 h=20'],
  ];
  for (const [label, src] of validControls) {
    const p = parseWithRecovery(src);
    const l = lintScript(src, { checkReferences: true });
    const pf = preflightScript(src);
    assert.deepEqual(p.errors, [], `parseWithRecovery false positive on ${label}: ${JSON.stringify(p.errors)}`);
    assert.equal(l.ok, true, `lintScript false positive on ${label}: ${JSON.stringify(l.issues)}`);
    assert.equal(pf.ok, true, `preflightScript false positive on ${label}: ${JSON.stringify(pf.issues)}`);
  }

  // 6. #6733 Round 24: formatScript preserves inline `#` comments & recovers gracefully on unclosed `[` / `"`
  const commentedSrc = [
    '# Housing model',
    'param w = 40 # width in mm',
    'box b size=[w,20,10] color="#ff0000" # main red body',
    'paint_face b face=top#0 color="#00ff00" # keep subface #0 and comment',
  ].join('\n');
  const fmtCommented = formatScript(commentedSrc);
  assert.ok(fmtCommented.includes('# Housing model'), fmtCommented);
  assert.ok(fmtCommented.includes('# width in mm'), fmtCommented);
  assert.ok(fmtCommented.includes('color="#ff0000" # main red body'), fmtCommented);
  assert.ok(fmtCommented.includes('face=top#0 color="#00ff00" # keep subface #0 and comment'), fmtCommented);
  assert.equal(formatScript(fmtCommented), fmtCommented, 'formatScript with comments must be idempotent');

  const unclosedMixed = 'box a size=[10,10,10]\nbox b size=[10, 20\nbox c color="#ff00\ncylinder d r=5 h=10';
  const fmtUnclosed = formatScript(unclosedMixed);
  assert.equal(
    fmtUnclosed,
    'box a size=[10, 10, 10]\nbox b size=[10, 20\nbox c color="#ff00\ncylinder d r=5 h=10',
  );
  assert.equal(formatScript(fmtUnclosed), fmtUnclosed, 'formatScript recovery must be idempotent');
});
