import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const packageRoot = resolve(import.meta.dirname, '..');
const repoRoot = resolve(packageRoot, '../..');
const require = createRequire(`${repoRoot}/package.json`);
const ts = require('typescript');

// Extract all top-level CadPartFeature['kind'] discriminants from @barocss/cad (including split part-types-*.ts modules).
const typesFile = resolve(repoRoot, 'packages/barocss-cad/src/part/part-types.ts');
const partDir = dirname(typesFile);
const typeAliases = new Map();
let rootAlias = null;

for (const fileName of readdirSync(partDir).filter((f) => /^part-types(?:-.*)?\.ts$/.test(f)).sort()) {
  const fullPath = resolve(partDir, fileName);
  const sf = ts.createSourceFile(fullPath, readFileSync(fullPath, 'utf8'), ts.ScriptTarget.Latest, true);
  for (const stmt of sf.statements) {
    if (ts.isTypeAliasDeclaration(stmt)) {
      typeAliases.set(stmt.name.text, { node: stmt.type, sf });
      if (fullPath === typesFile && stmt.name.text === 'CadPartFeature') {
        rootAlias = { node: stmt.type, sf };
      }
    }
  }
}
assert.ok(rootAlias, 'CadPartFeature type alias must exist in packages/barocss-cad/src/part/part-types.ts.');

const featureKinds = [];
const visitedAliases = new Set();
function collectFeatureKinds(node, sf, inLiteral = false) {
  if (!inLiteral && ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
    const refName = node.typeName.text;
    const target = typeAliases.get(refName);
    if (target && !visitedAliases.has(refName)) {
      visitedAliases.add(refName);
      collectFeatureKinds(target.node, target.sf);
      return;
    }
  }
  if (ts.isTypeLiteralNode(node)) {
    const member = node.members.find(
      (m) => ts.isPropertySignature(m) && m.name.getText(sf) === 'kind',
    );
    if (member) {
      const variants = ts.isUnionTypeNode(member.type) ? member.type.types : [member.type];
      for (const variant of variants) {
        if (ts.isLiteralTypeNode(variant) && ts.isStringLiteral(variant.literal)) {
          if (!featureKinds.includes(variant.literal.text)) featureKinds.push(variant.literal.text);
        }
      }
      return;
    }
  }
  const nextInLiteral = inLiteral || ts.isTypeLiteralNode(node);
  ts.forEachChild(node, (child) => collectFeatureKinds(child, sf, nextInLiteral));
}
collectFeatureKinds(rootAlias.node, rootAlias.sf);

const manifest = JSON.parse(readFileSync(resolve(packageRoot, 'feature-coverage.json'), 'utf8'));
assert.equal(manifest.schemaVersion, 2, 'feature-coverage.json must use schemaVersion 2.');
assert.ok(manifest.features && typeof manifest.features === 'object', 'feature-coverage.json must define features.');

const declaredKinds = Object.keys(manifest.features).sort();
const actualKinds = [...featureKinds].sort();
assert.deepEqual(
  declaredKinds,
  actualKinds,
  'CadPartFeature kind coverage drifted. Add or remove entries in feature-coverage.json.',
);

for (const [kind, testFile] of Object.entries(manifest.features)) {
  assert.ok(typeof testFile === 'string' && testFile.startsWith('test/') && testFile.endsWith('.test.ts'),
    `${kind}: coverage entry must reference a local test/*.test.ts file (got ${testFile}).`);
  assert.ok(existsSync(resolve(packageRoot, testFile)),
    `${kind}: referenced projection test does not exist: ${testFile}`);
}

console.log(`Feature coverage check passed: ${actualKinds.length} authored CAD feature kinds mapped to self-contained projection tests.`);
