import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

test('ParametersPanel renders inline formula validation alerts and resets Add value to default', () => {
  const tsx = readFileSync(resolve('src/ui/ParametersPanel.tsx'), 'utf8');
  assert.match(tsx, /const \[formulaErrors, setFormulaErrors\] = useState<Record<string, string>>\(\{\}\);/);
  assert.match(tsx, /className="param-expr-error" role="alert"\{?\s*>\{formulaErrors\[name\]\}<\/div>/);
  assert.match(tsx, /setAdding\(\{ name: '', value: '10' \}\);/);
  const css = readFileSync(resolve('src/styles.css'), 'utf8');
  assert.match(css, /\.param-expr-error\s*\{/);
});
