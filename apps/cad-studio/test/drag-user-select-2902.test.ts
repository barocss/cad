import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

const STYLES_PATH = resolve(process.cwd(), 'src/styles.css');

test('#2902: .studio disables accidental whole-page drag text selection while preserving selectable inputs & chat text', () => {
  const css = readFileSync(STYLES_PATH, 'utf8');
  assert.match(css, /html,\s*body,\s*#root\s*\{[^}]*user-select:\s*none;/s);
  assert.match(css, /\.studio\s*\{[^}]*user-select:\s*none;/s);
  assert.match(css, /\.studio\s*\{[^}]*-webkit-user-select:\s*none;/s);
  assert.match(css, /\.studio\s+input[\s\S]*?\.studio\s+textarea[\s\S]*?\.studio\s+\.chat-msg[\s\S]*?\{[^}]*user-select:\s*text;/s);
});
