import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const packageRoot = resolve(import.meta.dirname, '..');
const repoRoot = resolve(packageRoot, '../..');
const require = createRequire(`${repoRoot}/package.json`);
const ts = require('typescript');

// Extract all top-level CadPartFeature['kind'] discriminants from @barocss/cad.
const typesFile = resolve(repoRoot, 'packages/barocss-cad/src/part/part-types.ts');
const typesSource = ts.createSourceFile(typesFile, readFileSync(typesFile, 'utf8'), ts.ScriptTarget.Latest, true);
const alias = typesSource.statements.find(
  (node) => ts.isTypeAliasDeclaration(node) && node.name.text === 'CadPartFeature',
);
assert.ok(alias, 'CadPartFeature type alias must exist in packages/barocss-cad/src/part/part-types.ts.');

const featureKinds = [];
function collectFeatureKinds(node) {
  if (ts.isTypeLiteralNode(node)) {
    const member = node.members.find(
      (m) => ts.isPropertySignature(m) && m.name.getText(typesSource) === 'kind',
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
  ts.forEachChild(node, collectFeatureKinds);
}
collectFeatureKinds(alias.type);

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
