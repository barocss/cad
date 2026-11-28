import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve, relative } from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const packageRoot = resolve(import.meta.dirname, '..');
const root = resolve(packageRoot, '../..');
const require = createRequire(`${root}/package.json`);
const ts = require('typescript');
const cache = new Map();

function source(file) {
  if (!cache.has(file)) {
    const text = readFileSync(file, 'utf8');
    cache.set(file, ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  }
  return cache.get(file);
}

const modulePath = (from, specifier) => resolve(dirname(from), specifier.replace(/\.js$/, '.ts'));

function names(binding) {
  if (ts.isIdentifier(binding)) return [binding.text];
  return binding.elements?.flatMap(element => element.name ? names(element.name) : []) ?? [];
}

function declarations(file) {
  const src = source(file);
  const result = new Map();
  for (const node of src.statements) {
    const line = src.getLineAndCharacterOfPosition(node.getStart(src)).line + 1;
    if (ts.isVariableStatement(node)) {
      for (const declaration of node.declarationList.declarations) {
        for (const name of names(declaration.name)) {
          result.set(name, {
            name, owner: relative(root, file), line, declaration: 'variable',
            signature: declaration.type?.getText(src) ?? declaration.initializer?.getText(src).slice(0, 180) ?? null,
          });
        }
      }
    } else if (node.name && ts.isIdentifier(node.name)) {
      result.set(node.name.text, {
        name: node.name.text, owner: relative(root, file), line,
        declaration: ts.SyntaxKind[node.kind], signature: node.type?.getText(src) ?? null,
      });
    }
  }
  return result;
}

function exported(file, seen = new Set()) {
  if (seen.has(file)) return new Map();
  const next = new Set(seen).add(file);
  const src = source(file);
  const locals = declarations(file);
  const result = new Map();
  for (const node of src.statements) {
    if (ts.isExportDeclaration(node)) {
      if (!node.moduleSpecifier) {
        for (const entry of node.exportClause?.elements ?? []) {
          if (node.isTypeOnly || entry.isTypeOnly) continue;
          const declaration = locals.get(entry.propertyName?.text ?? entry.name.text);
          if (declaration && !['InterfaceDeclaration', 'TypeAliasDeclaration'].includes(declaration.declaration)) {
            result.set(entry.name.text, { ...declaration, name: entry.name.text });
          }
        }
        continue;
      }
      const child = modulePath(file, node.moduleSpecifier.text);
      assert.ok(existsSync(child), `Missing exported source module: ${child}`);
      const childExports = exported(child, next);
      if (node.exportClause && ts.isNamedExports(node.exportClause)) {
        for (const entry of node.exportClause.elements) {
          if (node.isTypeOnly || entry.isTypeOnly) continue;
          const name = entry.propertyName?.text ?? entry.name.text;
          const declaration = childExports.get(name) ?? declarations(child).get(name);
          if (declaration && !['InterfaceDeclaration', 'TypeAliasDeclaration'].includes(declaration.declaration)) {
            result.set(entry.name.text, { ...declaration, name: entry.name.text });
          }
        }
      } else {
        for (const [name, declaration] of childExports) result.set(name, declaration);
      }
    } else if (node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
      if (ts.isVariableStatement(node)) {
        for (const declaration of node.declarationList.declarations) {
          for (const name of names(declaration.name)) result.set(name, locals.get(name));
        }
      } else if (node.name && !ts.isInterfaceDeclaration(node) && !ts.isTypeAliasDeclaration(node)) {
        result.set(node.name.text, locals.get(node.name.text));
      }
    }
  }
  return result;
}

const typesFile = resolve(root, 'packages/barocss-cad/src/part/part-types.ts');
const types = source(typesFile);
const alias = types.statements.find(node => ts.isTypeAliasDeclaration(node) && node.name.text === 'CadPartFeature');
assert.ok(alias, 'CadPartFeature must remain an inspectable authored type.');
const featureKinds = [];

// Stop at a feature's own kind member. Do not count nested path, trim or profile discriminants.
function visitFeatureKind(node) {
  if (ts.isTypeLiteralNode(node)) {
    const member = node.members.find(member => ts.isPropertySignature(member) && member.name.getText(types) === 'kind');
    if (member) {
      const alternatives = ts.isUnionTypeNode(member.type) ? member.type.types : [member.type];
      for (const alternative of alternatives) {
        if (ts.isLiteralTypeNode(alternative) && ts.isStringLiteral(alternative.literal)) {
          if (!featureKinds.includes(alternative.literal.text)) featureKinds.push(alternative.literal.text);
        }
      }
      return;
    }
  }
  ts.forEachChild(node, visitFeatureKind);
}
visitFeatureKind(alias.type);

const modelFile = resolve(root, 'packages/barocss-cad/src/part/part-model.ts');
const model = source(modelFile);
const imports = new Map();
for (const node of model.statements) {
  if (!ts.isImportDeclaration(node) || !node.importClause?.namedBindings || !ts.isNamedImports(node.importClause.namedBindings)) continue;
  for (const entry of node.importClause.namedBindings.elements) imports.set(entry.name.text, modulePath(modelFile, node.moduleSpecifier.text));
}
const operation = model.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'operation');
assert.ok(operation, 'The authored operation dispatcher must exist.');
const cases = operation.body.statements.find(ts.isSwitchStatement).caseBlock.clauses;
const features = featureKinds.map(kind => {
  const caseIndex = cases.findIndex(clause => ts.isCaseClause(clause) && ts.isStringLiteral(clause.expression) && clause.expression.text === kind);
  if (caseIndex < 0) {
    return {
      kind, owner: relative(root, modelFile), delegated: false,
      ownerLine: model.getLineAndCharacterOfPosition(Math.max(0, model.text.indexOf(`'${kind}'`))).line + 1,
    };
  }
  let bodyIndex = caseIndex;
  while (!cases[bodyIndex].statements.length && bodyIndex + 1 < cases.length) bodyIndex++;
  const first = cases[bodyIndex].statements[0];
  const expression = first && ts.isReturnStatement(first) ? first.expression : null;
  const helper = expression && ts.isCallExpression(expression) && ts.isIdentifier(expression.expression) ? expression.expression.text : null;
  const owner = imports.get(helper);
  const dispatchLine = model.getLineAndCharacterOfPosition(cases[caseIndex].getStart(model)).line + 1;
  return {
    kind, owner: relative(root, owner ?? modelFile),
    ownerLine: owner ? declarations(owner).get(helper)?.line ?? 1 : dispatchLine,
    dispatch: `packages/barocss-cad/src/part/part-model.ts:${dispatchLine}`, helper,
  };
});
const publicFile = resolve(root, 'packages/barocss-cad/src/index.ts');
const values = [...exported(publicFile).values()].sort((a, b) => a.name.localeCompare(b.name));

const ledger = JSON.parse(readFileSync(resolve(packageRoot, 'operations-coverage.json'), 'utf8'));
assert.equal(ledger.schemaVersion, 1);
const statuses = new Set(['current-pass', 'recorded-pass', 'recorded-failure', 'historical-only', 'not-run', 'refused', 'not-projectable']);
assert.deepEqual(Object.keys(ledger.statusDefinitions).sort(), [...statuses].sort(), 'Every coverage status needs one definition.');
const evidence = new Map(ledger.evidence.map(entry => [entry.id, entry]));
assert.equal(evidence.size, ledger.evidence.length, 'Evidence IDs must be unique.');
for (const entry of evidence.values()) {
    assert.ok(typeof entry.artifact === 'string' && entry.artifact.length);
    assert.ok(typeof entry.scope === 'string' && entry.scope.length);
}
const unique = (rows, key, label) => { assert.equal(new Set(rows.map(row => row[key])).size, rows.length, `${label} cannot contain duplicates.`); };
unique(ledger.features, 'kind', 'Authored feature inventory');
assert.deepEqual(ledger.features.map(row => row.kind).sort(), [...featureKinds].sort(), 'Authored kind inventory drifted. Nested kind literals must not be counted.');
assert.equal(ledger.inventorySource.featureKinds, featureKinds.length);
function checkEntry(row, label) {
    assert.ok(statuses.has(row.status), `${label}: invalid status ${row.status}`);
    for (const field of ['owner', 'outputRoute', 'nextAction'])
        assert.ok(typeof row[field] === 'string' && row[field].length, `${label}: missing ${field}`);
    assert.ok(existsSync(resolve(root, row.owner)), `${label}: missing source owner`);
    assert.ok(Array.isArray(row.evidence), `${label}: evidence must be an array`);
    for (const id of row.evidence)
        assert.ok(evidence.has(id), `${label}: unknown evidence ${id}`);
    if (['current-pass', 'recorded-pass', 'recorded-failure', 'historical-only', 'refused'].includes(row.status)) {
        assert.ok(row.evidence.length > 0, `${label}: status requires actual scoped evidence`);
        assert.ok(row.evidenceCases?.length > 0, `${label}: exact evidence cases are required`);
    }
    for (const ref of row.evidenceCases ?? []) {
        assert.ok(row.evidence.includes(ref.evidence), `${label}: case evidence is not attached`);
        assert.ok(evidence.get(ref.evidence)?.caseIds?.includes(ref.case), `${label}: unknown exact evidence case ${ref.case}`);
    }
}
const actualFeatures = new Map(features.map(feature => [feature.kind, feature]));
for (const row of ledger.features) {
    const actual = actualFeatures.get(row.kind);
    assert.equal(row.owner, actual.owner, `${row.kind}: authored operation owner drifted`);
    assert.equal(row.helper, actual.helper, `${row.kind}: dispatch helper drifted`);
    assert.equal(row.dispatch, actual.dispatch, `${row.kind}: dispatch location drifted`);
    checkEntry(row, row.kind);
    assert.ok(row.representative && ['recorded', 'selected-not-run', 'not-yet-selected', 'planned', 'current'].includes(row.representative.state));
    assert.ok(typeof row.verificationOwner === 'string' && row.verificationOwner.length);
    assert.ok(Number.isInteger(row.executionStage) && row.executionStage >= 1);
    if (row.representative.state === 'not-yet-selected')
        assert.equal(row.representative.source, null);
    else
        assert.ok(typeof row.representative.source === 'string' && row.representative.source.length);
    for (const variant of row.variants ?? []) {
        assert.ok(typeof variant.id === 'string' && variant.id.length);
        assert.ok(statuses.has(variant.status));
        assert.ok(typeof variant.nextAction === 'string' && variant.nextAction.length);
        if (['current-pass', 'recorded-failure'].includes(variant.status))
            assert.ok(variant.evidence?.every(id => evidence.has(id)) && variant.evidence.length);
        if (variant.status === 'recorded-failure') {
            assert.ok(variant.evidenceCases?.length, 'A failed variant requires exact observed cases.');
            for (const ref of variant.evidenceCases) {
                assert.ok(variant.evidence.includes(ref.evidence));
                assert.ok(evidence.get(ref.evidence)?.caseIds?.includes(ref.case));
            }
        }
    }
}
unique(ledger.publicRuntimeExports, 'name', 'Public runtime export inventory');
assert.deepEqual(ledger.publicRuntimeExports.map(row => row.name).sort(), values.map(row => row.name).sort(), 'Explicit or export-star public runtime exports drifted.');
assert.equal(ledger.inventorySource.runtimeExports, values.length);
const actualValues = new Map(values.map(row => [row.name, row]));
for (const row of ledger.publicRuntimeExports) {
    checkEntry(row, row.name);
    assert.equal(row.owner, actualValues.get(row.name).owner, `${row.name}: source owner drifted`);
    assert.equal(row.signature, actualValues.get(row.name).signature, `${row.name}: captured return signature drifted`);
}
unique(ledger.publicBuilderFamilies, 'id', 'Public builder families');
const members = ledger.publicBuilderFamilies.flatMap(family => { assert.ok(family.coverageRule && Array.isArray(family.outputRoutes)); return family.members.map(name => ({ name, family: family.id })); });
unique(members, 'name', 'Family member inventory');
assert.deepEqual(members.map(row => row.name).sort(), values.map(row => row.name).sort());
const familyByName = new Map(members.map(row => [row.name, row.family]));
for (const row of ledger.publicRuntimeExports)
    assert.equal(familyByName.get(row.name), row.family, `${row.name}: family membership differs`);
for (const name of ['evaluateCadPart', 'finishBrepEdges', 'loftSolid', 'revolveProfile', 'sweepSolid', 'subdBrep', 'booleanAnalytic', 'facetBoolean', 'buildBrep', 'readObj', 'readStl'])
    assert.ok(actualValues.has(name), `Required modeling boundary missing: ${name}`);
const markdown = readFileSync(resolve(packageRoot, 'OPERATION_COVERAGE.md'), 'utf8');
const start = markdown.indexOf('| Kind | Owner |'), end = markdown.indexOf('## Public export boundaries', start), rows = [...markdown.slice(start, end).matchAll(/^\| `([^`]+)` \|/gm)].map(match => match[1]);
assert.deepEqual(rows.sort(), [...featureKinds].sort(), 'Readable feature table must match the machine ledger and source exactly.');
const publicRows = new Map(ledger.publicRuntimeExports.map(row => [row.name, row]));
for (const [name, route] of [['splitFaceAlongCurve', 'result.brep'], ['splitFaceAlongIsocline', 'result.brep'], ['extractSurfaceIsoCurve', 'result.curve'], ['evaluateCurveCurvature', 'none-report'], ['evaluateSurfaceCurvature', 'none-report']])
    assert.equal(publicRows.get(name)?.outputRoute, route, `${name}: return shape must take priority over its name`);
for (const row of ledger.publicRuntimeExports) {
    if (row.outputRoute === 'native-curve')
        assert.equal(row.signature, 'Curve');
    if (row.outputRoute === 'native-surface')
        assert.equal(row.signature, 'Surface');
    if (row.outputRoute === 'native-brep')
        assert.equal(row.signature, 'Brep');
    for (const [route, field, type] of [['result.brep', 'brep', 'Brep'], ['result.curve', 'curve', 'Curve'], ['result.surface', 'surface', 'Surface']])
        if (row.outputRoute === route)
            assert.ok(row.returnFields?.some(member => member.name === field && member.type === type), `${row.name}: native extraction field is missing`);
}

function authoredInputSnapshot(src, functionName, caseId) {
  const builder = src.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === functionName);
  assert.ok(builder?.body, `Missing authored input function: ${functionName}`);
  const declarations = builder.body.statements.filter(ts.isVariableStatement)
    .flatMap(statement => [...statement.declarationList.declarations]);
  function choose(node) {
    while (ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) node = node.expression;
    if (!ts.isConditionalExpression(node)) return node;
    const condition = node.condition;
    assert.ok(ts.isBinaryExpression(condition) && ts.isIdentifier(condition.left)
      && condition.left.text === 'id' && ts.isStringLiteral(condition.right)
      && condition.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken,
    'Authored fixture branches must use explicit id literals.');
    return choose(condition.right.text === caseId ? node.whenTrue : node.whenFalse);
  }
  function literal(node) {
    node = choose(node);
    if (ts.isStringLiteral(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (node.kind === ts.SyntaxKind.NullKeyword) return null;
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) {
      assert.ok(ts.isNumericLiteral(node.operand));
      return -Number(node.operand.text);
    }
    if (ts.isArrayLiteralExpression(node)) return node.elements.map(element => literal(element));
    assert.ok(ts.isObjectLiteralExpression(node), 'Fixture values must remain explicit JSON-compatible literals.');
    return Object.fromEntries(node.properties.map(property => {
      assert.ok(ts.isPropertyAssignment(property)
        && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)),
      'Fixture objects cannot contain computed properties or executable spreads.');
      return [property.name.text, literal(property.initializer)];
    }));
  }
  const value = name => {
    const initializer = declarations.find(node => node.name.getText(src) === name)?.initializer;
    assert.ok(initializer, `Missing authored input ${name}.`);
    return literal(initializer);
  };
  const features = value('features'), parameters = value('parameters');
  assert.ok(Array.isArray(features) && features.length);
  assert.ok(features.every(feature => typeof feature.id === 'string' && featureKinds.includes(feature.kind)));
  assert.equal(new Set(features.map(feature => feature.id)).size, features.length, 'Authored feature IDs must be unique.');
  const returned = builder.body.statements.find(ts.isReturnStatement)?.expression;
  assert.ok(returned && ts.isObjectLiteralExpression(returned), 'Authored input must return its explicit document.');
  const protocol = {};
  for (const key of ['format', 'version', 'units']) {
    const property = returned.properties.find(node => ts.isPropertyAssignment(node) && node.name.getText(src) === key);
    assert.ok(property, `Missing authored document field: ${key}`);
    protocol[key] = literal(property.initializer);
  }
  for (const key of ['features', 'parameters']) {
    const property = returned.properties.find(node => node.name?.getText(src) === key);
    assert.ok(property && (ts.isShorthandPropertyAssignment(property)
      || (ts.isPropertyAssignment(property) && ts.isIdentifier(property.initializer) && property.initializer.text === key)),
    'The document must return the verified feature and parameter declarations.');
  }
  return { features, parameters, protocol };
}

function literalRecord(src, declarationName) {
  const declaration = src.statements.filter(ts.isVariableStatement)
    .flatMap(node => [...node.declarationList.declarations])
    .find(node => node.name.getText(src) === declarationName);
  assert.ok(declaration?.initializer, `Missing literal declaration: ${declarationName}`);
  function read(node) {
    while (ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) node = node.expression;
    if (ts.isStringLiteral(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (node.kind === ts.SyntaxKind.NullKeyword) return null;
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) {
      assert.ok(ts.isNumericLiteral(node.operand));
      return -Number(node.operand.text);
    }
    if (ts.isArrayLiteralExpression(node)) return node.elements.map(read);
    assert.ok(ts.isObjectLiteralExpression(node), 'Generator records must remain JSON-compatible literal data.');
    return Object.fromEntries(node.properties.map(property => {
      assert.ok(ts.isPropertyAssignment(property) && (ts.isStringLiteral(property.name) || ts.isIdentifier(property.name)));
      return [property.name.text, read(property.initializer)];
    }));
  }
  return read(declaration.initializer);
}

for (const registry of ledger.projectionCaseRegistries ?? []) {
  const file = resolve(root, registry.source);
  assert.ok(existsSync(file), `Missing projection fixture registry: ${registry.source}`);
  const src = source(file);
  const tuples = new Map(src.statements.filter(ts.isVariableStatement)
    .flatMap(statement => [...statement.declarationList.declarations])
    .map(declaration => [declaration.name.getText(src), declaration]));
  function tupleIds(name, visiting = new Set()) {
    assert.ok(!visiting.has(name), `Circular fixture tuple: ${name}`);
    const declaration = tuples.get(name);
    assert.ok(declaration?.initializer, `Missing fixture case tuple: ${name}`);
    let initializer = declaration.initializer;
    while (ts.isAsExpression(initializer) || ts.isParenthesizedExpression(initializer)) {
      initializer = initializer.expression;
    }
    assert.ok(ts.isArrayLiteralExpression(initializer), 'Fixture IDs must remain explicit auditable tuples.');
    const active = new Set([...visiting, name]);
    return initializer.elements.flatMap(element => {
      if (ts.isStringLiteral(element)) return [element.text];
      assert.ok(ts.isSpreadElement(element) && ts.isIdentifier(element.expression),
        'Only local explicit tuple references may expand fixture IDs.');
      return tupleIds(element.expression.text, active);
    });
  }
  const ids = tupleIds(registry.exportName);
  assert.equal(new Set(ids).size, ids.length, `${registry.exportName}: duplicate source case IDs`);
  unique(registry.cases, 'id', registry.exportName);
  assert.deepEqual(registry.cases.map(row => row.id).sort(), ids.sort(), `${registry.exportName}: projection cases drifted`);
  function nativeChainFeatures(caseId) {
    const builder = src.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'chainFeatures');
    assert.ok(builder?.body, 'The authored chain fixture must expose its auditable chainFeatures function.');
    const branch = builder.body.statements.find(node => ts.isIfStatement(node)
      && ts.isBinaryExpression(node.expression)
      && ts.isStringLiteral(node.expression.right) && node.expression.right.text === caseId);
    assert.ok(branch && ts.isReturnStatement(branch.thenStatement), `${caseId}: missing explicit authored feature array`);
    const array = branch.thenStatement.expression;
    assert.ok(array && ts.isArrayLiteralExpression(array), `${caseId}: chain features must be an explicit array`);
    function kindOf(expression, visiting = new Set()) {
      if (ts.isIdentifier(expression)) {
        assert.ok(!visiting.has(expression.text), 'Circular local chain feature reference.');
        const initializer = tuples.get(expression.text)?.initializer;
        assert.ok(initializer, `Missing local feature: ${expression.text}`);
        return kindOf(initializer, new Set([...visiting, expression.text]));
      }
      assert.ok(ts.isObjectLiteralExpression(expression), 'Chain members must be explicit authored feature objects.');
      const direct = expression.properties.find(property => ts.isPropertyAssignment(property)
        && property.name.getText(src) === 'kind');
      if (direct) {
        assert.ok(ts.isStringLiteral(direct.initializer), 'Authored kind must remain a literal.');
        return direct.initializer.text;
      }
      const inherited = expression.properties.filter(ts.isSpreadAssignment).map(property => kindOf(property.expression, visiting));
      assert.equal(inherited.length, 1, 'A feature without a direct kind needs one explicit local feature spread.');
      return inherited[0];
    }
    const kinds = array.elements.map(element => kindOf(element));
    // Sketch profiles are dependencies, not solid-operation membership in chain receipts.
    return { kinds: [...new Set(kinds)].filter(kind => kind !== 'sketch'), finalKind: kinds.at(-1) };
  }
  if (registry.evaluationSource) {
    const evaluation = source(resolve(root, registry.evaluationSource));
    const builder = evaluation.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === registry.evaluationFunction);
    assert.ok(builder?.body, 'Missing actual native evaluation builder.');
    const cadImports = new Set();
    for (const statement of evaluation.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)
        || statement.moduleSpecifier.text !== '@barocss/cad') continue;
      const bindings = statement.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      for (const element of bindings.elements) {
        const exportedName = element.propertyName?.text ?? element.name.text;
        if (!element.isTypeOnly && exportedName === element.name.text) cadImports.add(exportedName);
      }
    }
    const calls = new Set();
    function visitCall(node) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) calls.add(node.expression.text);
      ts.forEachChild(node, visitCall);
    }
    visitCall(builder.body);
    if (registry.oneShot) assert.ok(!calls.has('reevaluate'), 'A one-shot generator cannot claim cached reevaluation.');
    if (registry.separateCachedAppendCaseIds) {
      const branch = builder.body.statements.find(node => ts.isIfStatement(node)
        && node.thenStatement.getText(evaluation).includes('reevaluate('));
      assert.ok(branch, 'Missing separate cached append control branch.');
      function selectedCases(expression) {
        if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
          return [...selectedCases(expression.left), ...selectedCases(expression.right)];
        }
        assert.ok(ts.isBinaryExpression(expression)
          && expression.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken
          && ts.isIdentifier(expression.left) && expression.left.text === 'id'
          && ts.isStringLiteral(expression.right), 'Cached controls need explicit case-ID predicates.');
        return [expression.right.text];
      }
      assert.deepEqual(selectedCases(branch.expression).sort(), [...registry.separateCachedAppendCaseIds].sort());
      assert.ok(cadImports.has('reevaluate') && calls.has('reevaluate'));
    }

    for (const row of registry.cases) {
      assert.deepEqual(row.evaluationApis, registry.evaluationApis ?? ['evaluateCadPart', 'reevaluate']);
      for (const api of row.evaluationApis) {
        assert.ok(cadImports.has(api), `${api} must resolve to the actual public CAD import.`);
        assert.ok(calls.has(api), `Missing actual ${api} call in the declared builder.`);
      }
    }
  }
  if (registry.literalDocuments) {
    const documents = literalRecord(src, registry.literalDocuments);
    const provenance = literalRecord(src, registry.literalSources);
    assert.deepEqual(Object.keys(documents).sort(), [...ids].sort());
    assert.deepEqual(Object.keys(provenance).sort(), [...ids].sort());
    const builder = src.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === registry.inputFunction);
    const returned = builder?.body?.statements.find(ts.isReturnStatement)?.expression;
    assert.ok(returned && ts.isCallExpression(returned) && returned.expression.getText(src) === 'structuredClone'
      && returned.arguments.length === 1 && returned.arguments[0].getText(src) === 'document',
    'Generator inputs must clone the verified document without transformation.');
    const selected = builder.body.statements.filter(ts.isVariableStatement)
      .flatMap(node => [...node.declarationList.declarations])
      .find(node => node.name.getText(src) === 'document')?.initializer;
    assert.ok(selected && ts.isElementAccessExpression(selected)
      && selected.expression.getText(src) === registry.literalDocuments && selected.argumentExpression.getText(src) === 'id');
    for (const row of registry.cases) {
      const document = documents[row.id], origin = provenance[row.id];
      assert.deepEqual(row.inputDocument, document, `${row.id}: literal generator input drifted`);
      assert.deepEqual(row.source, origin, `${row.id}: source provenance drifted`);
      const bytes = readFileSync(resolve(root, origin.source));
      const bodyInput = registry.provenanceContract === 'body-operation-portable-input-v1';
      const hardwareInput = registry.provenanceContract === 'hardware-portable-input-v1';
      assert.equal(createHash('sha256').update(bytes).digest('hex'), bodyInput || hardwareInput ? origin.sourceSha256 : origin.sha256, 'Pinned source bytes changed.');
      assert.deepEqual({ format: document.format, version: document.version, units: document.units }, registry.inputProtocol);
      if (hardwareInput) {
        assert.equal(origin.selection, 'conformance-part-document');
        assert.ok(typeof origin.selectionBasis === 'string' && origin.selectionBasis.length > 0);
        for (const field of ['sourceSha256', 'preparedInputSha256', 'portableInputSha256']) assert.match(origin[field], /^[a-f0-9]{64}$/);
        assert.equal(createHash('sha256').update(JSON.stringify(document)).digest('hex'), origin.portableInputSha256);
        assert.equal(createHash('sha256').update(JSON.stringify(document, null, 2) + '\n').digest('hex'), origin.preparedInputSha256);
        const original = JSON.parse(bytes);
        assert.deepEqual(document, original.input.partDocument);
        assert.deepEqual(origin.expect, original.expect); assert.equal(origin.oracle, original.oracle);
        // The complete literal document is pinned above, including assembly predecessors.
        assert.equal(document.features.at(-1).id, row.qualifiedFeatureId);
        assert.equal(document.features.at(-1).kind, row.authoredKind);
      } else if (bodyInput) {
        assert.ok(['conformance-part-document', 'literal-test-helper-expansion'].includes(origin.selection));
        assert.ok(typeof origin.selectionBasis === 'string' && origin.selectionBasis.length > 0);
        assert.ok(existsSync(resolve(root, origin.owner.replace(/:\d+$/, ''))), 'Missing native operation owner.');
        for (const field of ['sourceSha256', 'preparedInputSha256', 'portableInputSha256']) assert.match(origin[field], /^[a-f0-9]{64}$/);
        assert.equal(createHash('sha256').update(JSON.stringify(document)).digest('hex'), origin.portableInputSha256, 'Compact portable input bytes drifted.');
        // Prepared snapshots use two-space JSON plus one final newline.
        // This pins reviewed helper expansion, not a new geometric proof.
        assert.equal(createHash('sha256').update(JSON.stringify(document, null, 2) + '\n').digest('hex'), origin.preparedInputSha256, 'Prepared literal input drifted.');
        if (origin.selection === 'conformance-part-document') {
          assert.deepEqual(document, JSON.parse(bytes).input.partDocument, 'Conformance document differs from the actual source.');
        } else {
          assert.match(origin.source, /\/test\/.*\.test\.mjs$/);
          assert.match(origin.sourceLines, /^\d+[–-]\d+$/);
        }
        assert.equal(document.features.at(-1).id, row.qualifiedFeatureId);
        assert.equal(document.features.at(-1).kind, row.authoredKind);
        assert.equal(row.cachedAppendControlPlanned, registry.separateCachedAppendCaseIds.includes(row.id));
      } else {
        assert.deepEqual(document, JSON.parse(bytes).input.partDocument, 'Generator input differs from its reviewed source document.');
        assert.equal(document.features.length, 1, 'This standalone stage requires one actual authored generator.');
        assert.equal(document.features[0].id, row.qualifiedFeatureId);
        assert.equal(document.features[0].kind, row.authoredKind);
      }
      assert.equal(origin.kind, row.authoredKind);
    }
  }
  for (const row of registry.cases) {
    assert.ok(statuses.has(row.status));
    assert.ok(['evaluateCadPart', 'booleanAnalytic', 'booleanPolyhedra', 'facetBoolean'].includes(row.route));
    for (const id of row.evidence) assert.ok(evidence.has(id));
    if (registry.finalFeatureFunction) {
      const builder = src.statements.find(node => ts.isFunctionDeclaration(node)
        && node.name?.text === registry.finalFeatureFunction);
      const statement = builder?.body?.statements.find(ts.isReturnStatement);
      assert.ok(statement?.expression && ts.isArrayLiteralExpression(statement.expression),
        'The final feature builder must return an auditable array.');
      const final = statement.expression.elements.at(-1);
      assert.ok(final && ts.isObjectLiteralExpression(final), 'The final authored feature must be explicit.');
      for (const [key, expected] of Object.entries({ kind: row.authoredKind, ...row.parameters })) {
        const property = final.properties.find(node => ts.isPropertyAssignment(node) && node.name.getText(src) === key);
        assert.ok(property, `Missing final authored parameter: ${key}`);
        const value = property.initializer;
        assert.ok(ts.isStringLiteral(value) || ts.isNumericLiteral(value), 'Final parameters must remain literal.');
        assert.equal(ts.isNumericLiteral(value) ? Number(value.text) : value.text, expected,
          `${row.id}: final feature ${key} differs from its bounded ledger case`);
      }
    }
    if (registry.featureInputFunction) {
      const actualInput = authoredInputSnapshot(src, registry.featureInputFunction, row.id);
      assert.deepEqual(registry.inputProtocol, actualInput.protocol, `${row.id}: authored document protocol drifted`);
      assert.deepEqual(row.inputFeatures, actualInput.features, `${row.id}: authored feature input drifted`);
      assert.deepEqual(row.inputParameters, actualInput.parameters, `${row.id}: authored parameter input drifted`);
      const qualified = actualInput.features.find(feature => feature.id === row.qualifiedFeatureId);
      assert.equal(qualified?.kind, row.authoredKind, `${row.id}: qualified feature is not an actual input member`);
      assert.equal(row.finalAuthoredKind, actualInput.features.at(-1).kind, `${row.id}: final operation differs`);
      assert.deepEqual(row.authoredKinds, [...new Set(actualInput.features.map(feature => feature.kind).filter(kind => kind !== 'sketch'))]);
    }
    if (row.authoredKinds && !registry.featureInputFunction) {
      assert.equal(row.route, 'evaluateCadPart', 'Authored chain membership requires the authored evaluator.');
      assert.ok(row.authoredKinds.length && row.authoredKinds.every(kind => featureKinds.includes(kind)));
      assert.equal(new Set(row.authoredKinds).size, row.authoredKinds.length, 'Chain authored kinds must be unique.');
      assert.ok(row.authoredKinds.includes(row.authoredKind), 'The final authored kind must belong to its chain.');
      const actualChain = nativeChainFeatures(row.id);
      assert.deepEqual(row.authoredKinds, actualChain.kinds, `${row.id}: chain membership differs from actual authored feature kinds`);
      assert.equal(row.authoredKind, actualChain.finalKind, `${row.id}: final authored kind differs from its actual final feature`);
    }
    if (['current-pass', 'recorded-pass', 'refused'].includes(row.status)) {
      assert.ok(row.evidence.length && row.evidenceCases?.length,
        `${row.id}: an earned case status requires exact evidence cases`);
    }
    for (const ref of row.evidenceCases ?? []) {
      assert.ok(row.evidence.includes(ref.evidence), `${row.id}: unattached evidence case`);
      assert.ok(evidence.get(ref.evidence)?.caseIds?.includes(ref.case),
        `${row.id}: unknown exact evidence case ${ref.case}`);
    }
  }
}

const projectionCases = new Map((ledger.projectionCaseRegistries ?? []).flatMap(registry => registry.cases.map(row => [row.id, row])));
for (const feature of ledger.features) {
  for (const variant of feature.variants ?? []) {
    if (!variant.projectionCase) continue;
    const row = projectionCases.get(variant.projectionCase);
    assert.ok(row, `${feature.kind}: unknown projection case`);
    assert.equal(row.route, 'evaluateCadPart', 'Authored feature coverage must use the authored evaluator.');
    assert.ok((row.authoredKinds ?? [row.authoredKind]).includes(feature.kind), 'A direct engine or unrelated chain case cannot establish a different authored kind.');
  }
}
for (const entry of ledger.publicRuntimeExports) {
  for (const variant of entry.variants ?? []) {
    if (variant.projectionCase) assert.equal(projectionCases.get(variant.projectionCase)?.route, entry.name, 'Direct API case route must match its public entry point.');
    for (const id of variant.evaluationCases ?? []) assert.ok(projectionCases.get(id)?.evaluationApis?.includes(entry.name), 'Cached-evaluation evidence must use the actual public API.');
  }
}

const mixed = ledger.mixedChainScene;
if (mixed) {
  assert.ok(statuses.has(mixed.status));
  const src = source(resolve(root, mixed.source));
  const builder = src.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === mixed.builder);
  assert.ok(builder?.body, 'Missing declared mixed scene builder.');
  const items = builder.body.statements.filter(ts.isVariableStatement)
    .flatMap(node => [...node.declarationList.declarations])
    .find(node => node.name.getText(src) === 'items')?.initializer;
  assert.ok(items && ts.isArrayLiteralExpression(items), 'Mixed scene items must remain an auditable array.');
  const actual = items.elements.map(item => {
    assert.ok(ts.isObjectLiteralExpression(item));
    const field = key => {
      const property = item.properties.find(node => ts.isPropertyAssignment(node) && node.name.getText(src) === key);
      assert.ok(property && ts.isStringLiteral(property.initializer), `Mixed item needs literal ${key}.`);
      return property.initializer.text;
    };
    return { id: field('id'), kind: field('kind') };
  });
  assert.deepEqual(mixed.items, actual, 'Mixed scene item identities/kinds drifted from the ledger.');
  assert.deepEqual([...new Set(actual.map(item => item.kind))].sort(), [...mixed.requiredKinds].sort());
  assert.equal(new Set(actual.map(item => item.id)).size, actual.length, 'Mixed item IDs must be unique.');
  if (mixed.status === 'current-pass') assert.ok(mixed.evidence.length && mixed.evidenceCases.length);
  for (const ref of mixed.evidenceCases) {
    assert.ok(mixed.evidence.includes(ref.evidence));
    assert.ok(evidence.get(ref.evidence)?.caseIds?.includes(ref.case), 'Mixed scene evidence case is unknown.');
  }
}

console.log(`Coverage inventory passed: ${featureKinds.length} authored kinds, ${values.length} runtime public exports, ${ledger.publicBuilderFamilies.length} explicit families. Coverage statuses remain scoped; inventory membership is not a Projection pass.`);
