import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { CAD_ERROR_CODES, CAD_REFUSAL_CODES, CadPartError, evaluateCadPart, refusalCodeOf } from '../dist/index.js';

// R7.3a batch 2 (D278): the kernel's one list of codes, kept whole against the sources.
// `CadPartError` / `refusalCodeOf` is shared by `@barocss/cad` and its extracted part-kernel
// companion packages (`barocss-cad-frames`, `barocss-cad-sheet`, `barocss-cad-parts`).
const pkg = resolve(import.meta.dirname, '..'), ts = createRequire(join(pkg, 'package.json'))('typescript');
const packagesDir = resolve(pkg, '..');
const REFUSAL_SCAN_PACKAGES = Object.freeze(['barocss-cad', 'barocss-cad-frames', 'barocss-cad-sheet', 'barocss-cad-parts']);
function collectTsFiles(dir, out = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) collectTsFiles(p, out);
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}
const files = collectTsFiles(join(pkg, 'src'));
const refusalSourceFiles = REFUSAL_SCAN_PACKAGES.flatMap(name => collectTsFiles(join(packagesDir, name, 'src')));

function bracketedRefusalCodesIn(sf) {
  const found = new Set();
  ts.forEachChild(sf, function visit(n) {
    const text = ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) ? n.text : ts.isTemplateExpression(n) ? [n.head.text, ...n.templateSpans.map(s => s.literal.text)].join('…') : null;
    if (text !== null) for (const m of text.matchAll(/\[([A-Z][A-Z0-9_]+)\]/g)) found.add(m[1]);
    // Refusal helpers bracket uppercase code unions at runtime. Lowercase result reasons are predicates on their own types.
    if (ts.isTypeAliasDeclaration(n) && /Refusal$/.test(n.name.text) && ts.isUnionTypeNode(n.type)) {
      for (const t of n.type.types) {
        if (ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal) && /^[A-Z][A-Z0-9_]+$/.test(t.literal.text)) found.add(t.literal.text);
      }
    }
    ts.forEachChild(n, visit);
  });
  return found;
}

test('R7.3a: CAD_REFUSAL_CODES is every bracketed code the kernel and part-kernel packages carry, and only those', () => {
  const found = new Set();
  for (const f of refusalSourceFiles) {
    const sf = ts.createSourceFile(f, readFileSync(f, 'utf8'), ts.ScriptTarget.ES2022, true);
    for (const code of bracketedRefusalCodesIn(sf)) found.add(code);
  }
  assert.deepEqual([...CAD_REFUSAL_CODES].sort(), [...found].sort());
  const errorSet = new Set(CAD_ERROR_CODES);
  assert.deepEqual(CAD_REFUSAL_CODES.filter(code => !errorSet.has(code)), []);
});

test('R7.3a: CAD_ERROR_CODES holds every code a kernel error class can carry', () => {
  const program = ts.createProgram(files, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, strict: true, noEmit: true });
  const checker = program.getTypeChecker(), all = new Set(CAD_ERROR_CODES), missing = [];
  let classes = 0, factories = 0;
  for (const sf of program.getSourceFiles()) {
    if (!sf.fileName.startsWith(join(pkg, 'src'))) continue;
    ts.forEachChild(sf, function visit(n) {
      if (ts.isClassDeclaration(n) && n.name && n.heritageClauses?.some(h => h.types.some(t => t.expression.getText() === 'KernelError'))) {
        classes++;
        const p = checker.getTypeAtLocation(n).getProperty('code'), t = checker.getTypeOfSymbolAtLocation(p, n);
        for (const u of t.isUnion() ? t.types : [t]) if (u.isStringLiteral() && !all.has(u.value)) missing.push(`${n.name.text}: ${u.value}`);
      }
      // (A module's refusal folded into a factory (D279): `kernelRefusal(…) as KernelError & { readonly code: C }`, its C.)
      if (ts.isAsExpression(n) && ts.isCallExpression(n.expression) && n.expression.expression.getText() === 'kernelRefusal') {
        factories++;
        const p = checker.getTypeAtLocation(n).getProperty('code'), t = checker.getTypeOfSymbolAtLocation(p, n);
        for (const u of t.isUnion() ? t.types : [t]) if (u.isStringLiteral() && !all.has(u.value)) missing.push(`${sf.fileName}: ${u.value}`);
      }
      // (A class whose code is a plain string passes it as `{ code: 'X' }`.)
      if (ts.isPropertyAssignment(n) && n.name.getText() === 'code' && ts.isStringLiteral(n.initializer) && /^[A-Z][A-Z0-9_]+$/.test(n.initializer.text) && !all.has(n.initializer.text) && /KernelError|super\(/.test(n.parent.parent?.getText() ?? '')) missing.push(`${sf.fileName}: ${n.initializer.text}`);
      ts.forEachChild(n, visit);
    });
  }
  assert.ok(classes > 100 && factories >= 21, // (106 classes after R7.3d)
    `${classes} classes, ${factories} module refusals`);
  assert.deepEqual(missing, []);
});

test('R7.3a batch 2: a part-model refusal carries its message\'s specific code, its category in details', () => {
  const coded = new CadPartError('PARAMETER', 'n3', '[RADIUS_EXCEEDS_FACE] the radius 9 mm exceeds the face');
  assert.equal(coded.code, 'RADIUS_EXCEEDS_FACE'); assert.deepEqual(coded.details, { category: 'PARAMETER' });
  assert.equal(coded.message, 'n3: [RADIUS_EXCEEDS_FACE] the radius 9 mm exceeds the face');
  const plain = new CadPartError('INPUT', 'n2', 'edges must list 1 to 512 edge names');
  assert.equal(plain.code, 'INPUT'); assert.deepEqual(plain.details, { category: 'INPUT' }); assert.equal(plain.message, 'n2: edges must list 1 to 512 edge names');
  // (A bracketed word that is no refusal code of the kernel's is left in the words.)
  assert.equal(refusalCodeOf('no edge named [NOT_A_CODE_X]'), undefined);
  assert.throws(() => evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [{ id: 'a', kind: 'extrude', sketch: 'nope', height: 1 }] }),
    e => e.code === 'REFERENCE' && e.details.category === 'REFERENCE' && e.message === 'a: sketch: no earlier feature nope');
});

test('a fillet or chamfer listing more than 512 edges is refused by its own code; an empty list keeps the old message', () => {
  const doc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
  const base = [{ id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] }, { id: 'e1', kind: 'extrude', sketch: 's', height: 5 }];
  const edges = Array.from({ length: 513 }, (_, i) => `e1.side${i}|e1.top`);
  for (const kind of ['fillet', 'chamfer']) {
    assert.throws(() => evaluateCadPart(doc([...base, { id: 'f', kind, target: 'e1', edges, ...(kind === 'fillet' ? { radius: 1 } : { distance: 1 }) }])),
      e => e.code === 'FINISH_EDGES_LIMIT' && e.details.category === 'INPUT' && e.message.includes(`a ${kind} takes at most 512 edges`) && e.message.includes('lists 513'));
  }
  assert.throws(() => evaluateCadPart(doc([...base, { id: 'f', kind: 'fillet', target: 'e1', edges: [], radius: 1 }])),
    e => e.code === 'INPUT' && e.message.includes('edges must list 1 to 512 edge names'));
});


// Scanner controls are source-only inputs. They do not call native geometry or add catalogue members.
const auditedCodes = source => {
  const sf = ts.createSourceFile('error-code-audit-control.ts', source, ts.ScriptTarget.ES2022, true);
  assert.deepEqual(sf.parseDiagnostics, [], 'the synthetic audit source must parse before classification');
  return [...bracketedRefusalCodesIn(sf)].sort();
};

test('refusal catalogue audit excludes structured unsupported result reasons even when the type ends in Refusal', () => {
  const source = [
    "type BrepEdgeContinuityRefusal = 'edge-not-found' | 'invalid-incidence' | 'same-face-seam' | 'faceted-geometry' | 'missing-pcurve' | 'binding-mismatch' | 'derivative-unavailable';",
    "type ContinuityResult = { status: 'unsupported'; edgeId: string; reason: BrepEdgeContinuityRefusal };",
    "const refuse = (reason: BrepEdgeContinuityRefusal): ContinuityResult => ({ status: 'unsupported', edgeId: 'edge', reason });",
  ].join('\n');
  assert.deepEqual(auditedCodes(source), []);
  for (const reason of ['edge-not-found', 'invalid-incidence', 'same-face-seam', 'faceted-geometry', 'missing-pcurve', 'binding-mismatch', 'derivative-unavailable']) {
    assert.equal(CAD_REFUSAL_CODES.includes(reason), false);
    assert.equal(refusalCodeOf('[' + reason + '] a structured result reason'), undefined);
  }
});

test('refusal catalogue audit retains real uppercase bracketed codes and exposes an unlisted new runtime code', () => {
  const found = auditedCodes("throw new Error('[RADIUS_EXCEEDS_FACE] radius exceeds face'); throw new Error('[CATALOGUE_FUTURE_CODE] new actual error');");
  assert.deepEqual(found, ['CATALOGUE_FUTURE_CODE', 'RADIUS_EXCEEDS_FACE']);
  assert.equal(CAD_REFUSAL_CODES.includes('RADIUS_EXCEEDS_FACE'), true);
  assert.deepEqual(found.filter(code => !CAD_REFUSAL_CODES.includes(code)), ['CATALOGUE_FUTURE_CODE']);
});

test('refusal catalogue audit keeps uppercase runtime-bracketed union members and template fragments', () => {
  const source = [
    "type FilletRefusal = 'TANGENT_FACES' | 'RADIUS_EXCEEDS_CURVATURE';",
    "function refuse(code: FilletRefusal) { throw new Error(`[${code}] detail`); }",
    "throw new Error(`[FINISH_EDGES_LIMIT] ${requested} edges`);",
  ].join('\n');
  assert.deepEqual(auditedCodes(source), ['FINISH_EDGES_LIMIT', 'RADIUS_EXCEEDS_CURVATURE', 'TANGENT_FACES']);
});

test('refusal catalogue audit ignores comments, unbracketed status literals and lowercase bracket labels', () => {
  const source = [
    "// [COMMENT_ONLY_CODE] is not a runtime string literal.",
    "type MeasurementReason = 'UNAVAILABLE' | 'UNSUPPORTED';",
    "const result = { status: 'unsupported', reason: 'binding-mismatch' };",
    "const note = '[edge-not-found] is a report label';",
  ].join('\n');
  assert.deepEqual(auditedCodes(source), []);
});

test('Issue #1306: Project Curve refusal codes and CHAMFER_ANGLE_EXCEEDS_CORNER are published and preserved by refusalCodeOf and evaluateCadPart', () => {
  const projectCodes = [
    'PROJECT_CURVE_CURVE',
    'PROJECT_CURVE_DIRECTION',
    'PROJECT_CURVE_FACES',
    'PROJECT_CURVE_MISS',
    'PROJECT_CURVE_OFF_FACE',
    'PROJECT_CURVE_UNSUPPORTED_FACE',
  ];
  for (const code of [...projectCodes, 'CHAMFER_ANGLE_EXCEEDS_CORNER']) {
    assert.equal(CAD_REFUSAL_CODES.includes(code), true, `${code} must be in CAD_REFUSAL_CODES`);
    assert.equal(CAD_ERROR_CODES.includes(code), true, `${code} must be in CAD_ERROR_CODES`);
    assert.equal(refusalCodeOf(`[${code}] detail`), code, `refusalCodeOf must resolve ${code}`);
  }
  const base = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
    { id: 'e', kind: 'extrude', sketch: 's', height: 5 },
  ];
  const doc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
  assert.throws(
    () => evaluateCadPart(doc([...base, { id: 'p', kind: 'project-curve', target: 'e', faces: ['e.top'], curves: [], mode: 'along-direction', direction: [0, 0, -1] }])),
    e => e instanceof CadPartError && e.code === 'PROJECT_CURVE_CURVE' && e.details.category === 'INPUT' && refusalCodeOf(e.message) === 'PROJECT_CURVE_CURVE',
  );
  assert.throws(
    () => evaluateCadPart(doc([...base, { id: 'p', kind: 'project-curve', target: 'e', faces: [], curves: [{ degree: 1, knots: [0, 0, 1, 1], controlPoints: [[2, 2, 8], [8, 8, 8]], weights: [1, 1] }], mode: 'along-direction', direction: [0, 0, -1] }])),
    e => e instanceof CadPartError && e.code === 'PROJECT_CURVE_FACES' && e.details.category === 'INPUT' && refusalCodeOf(e.message) === 'PROJECT_CURVE_FACES',
  );
});
