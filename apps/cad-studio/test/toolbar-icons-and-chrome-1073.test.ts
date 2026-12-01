import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { CAD_ICONS, CadIcon } from '../src/ui/cadIcons';
import { commandIconName } from '../src/ui/commandIcons';

const studioRoot = resolve(import.meta.dirname, '..');

test('#1073: all 11 deduplicated modeling commands resolve to distinct, registered CAD icons', () => {
  const expected: Record<string, string> = {
    rib: 'cad-rib',
    sew: 'cad-sew',
    thicken: 'cad-thicken',
    'replace-face': 'cad-replace-face',
    'assembly-cut': 'cad-assembly-cut',
    'band-surface': 'cad-band-surface',
    'smooth-screw': 'cad-smooth-screw',
    'fill-feature-pattern': 'cad-pattern-fill',
    'curve-feature-pattern': 'cad-pattern-curve',
    'rectangular-feature-pattern': 'cad-pattern-rect',
    'delete-face': 'cad-delete-face',
  };

  for (const [cmdId, iconName] of Object.entries(expected)) {
    assert.equal(commandIconName(cmdId, 'fallback'), iconName);
    assert.ok(Object.hasOwn(CAD_ICONS, iconName), `CAD_ICONS must define ${iconName}`);
    const svg = renderToStaticMarkup(createElement(CadIcon, { name: iconName }));
    assert.match(svg, /<svg[^>]*class="cad-icon"/);
    assert.ok(svg.length > 80, `${iconName} SVG should render non-empty geometry`);
  }

  // Verify previously colliding pairs are now distinct.
  assert.notEqual(commandIconName('rib', 'cad-extrude'), commandIconName('extrude', 'cad-extrude'));
  assert.notEqual(commandIconName('sew', 'cad-shell'), commandIconName('shell', 'cad-shell'));
  assert.notEqual(commandIconName('thicken', 'cad-shell'), commandIconName('shell', 'cad-shell'));
  assert.notEqual(commandIconName('replace-face', 'cad-offset-face'), commandIconName('offset-face', 'cad-offset-face'));
  assert.notEqual(commandIconName('assembly-cut', 'cad-hole'), commandIconName('hole', 'cad-hole'));
  assert.notEqual(commandIconName('band-surface', 'cad-loft'), commandIconName('loft', 'cad-loft'));
  assert.notEqual(commandIconName('smooth-screw', 'cad-loft'), commandIconName('loft', 'cad-loft'));
  assert.notEqual(commandIconName('fill-feature-pattern', 'cad-pattern-linear'), commandIconName('linear-pattern', 'cad-pattern-linear'));
  assert.notEqual(commandIconName('curve-feature-pattern', 'cad-pattern-linear'), commandIconName('linear-pattern', 'cad-pattern-linear'));
  assert.notEqual(commandIconName('rectangular-feature-pattern', 'cad-pattern-linear'), commandIconName('linear-pattern', 'cad-pattern-linear'));
  assert.equal(commandIconName('delete-face', 'delete'), 'cad-delete-face');
});

test('#1073: TopBar tool grouping, labeled More rail, Variants visibility, and Quickstart blank-sketch transition', () => {
  const topBarSrc = readFileSync(resolve(studioRoot, 'src/ui/StudioTopBar.tsx'), 'utf8');
  assert.equal((topBarSrc.match(/className="tool-group-start"/g) ?? []).length, 3);

  const modelToolsSrc = readFileSync(resolve(studioRoot, 'src/ui/ModelTools.tsx'), 'utf8');
  assert.match(modelToolsSrc, /<CommandButtons list=\{visible\}[^>]*showLabel/);
  assert.doesNotMatch(modelToolsSrc, /data-tip="All commands"/);

  const appSrc = readFileSync(resolve(studioRoot, 'src/App.tsx'), 'utf8');
  assert.match(appSrc, /showLauncher=\{[^}]*doc\.nodes\.length > 0\}/);

  const sessionSrc = readFileSync(resolve(studioRoot, 'src/app/controllers/useStudioSessionController.ts'), 'utf8');
  assert.match(sessionSrc, /cardId === 'blank-sketch'[\s\S]*?setToast\(null\)[\s\S]*?requestAnimationFrame/);

  const css = readFileSync(resolve(studioRoot, 'src/styles.css'), 'utf8');
  assert.match(css, /\.tools-tray > \.tool-group-start:not\(:first-child\)::before/);
  assert.match(css, /\.sketch-focus-pill \.finish \.kbd/);
});
