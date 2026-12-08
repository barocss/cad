import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { ViewCube } from '../src/viewport/ViewCube.tsx';

test('#1929 ViewCube clips every face label to its polygon and hides grazing foreshortened labels', () => {
  // Grazing RIGHT face (camera nearly aligned with -Y/+Z, slightly right so RIGHT has small positive depth ~0.18)
  const right = [0.98, 0.18, 0] as const;
  const up = [0, 0, 1] as const;
  const forward = [-0.18, 0.98, 0] as const; // toward(RIGHT=[1,0,0]) = 0.18 <= 0.34, toward(FRONT=[0,-1,0]) = 0.98
  const html = renderToStaticMarkup(
    createElement(ViewCube, {
      right: [...right],
      up: [...up],
      forward: [...forward],
      onLook: () => {},
      onOrbit: () => {},
    }),
  );

  // Every rendered label has a matching polygon clipPath
  assert.match(html, /<clipPath id="vc-clip-FRONT">/);
  assert.match(html, /<clipPath id="vc-clip-RIGHT">/);
  assert.match(html, /clip-path="url\(#vc-clip-RIGHT\)"/);

  // Grazing RIGHT label fades to opacity 0 while FRONT stays opaque
  assert.match(html, /clip-path="url\(#vc-clip-RIGHT\)" style="opacity:0">RIGHT</);
  assert.match(html, /clip-path="url\(#vc-clip-FRONT\)" style="opacity:1">FRONT</);
});

test('#1929 Viewport hides bottom-left XYZ axis triad in Render workspace', () => {
  const vpSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/viewport/Viewport.tsx'), 'utf8');
  assert.match(vpSrc, /if \(!propsRef\.current\.render\)\s*\{\s*\['#e5534b', '#57b26b', '#4f8ff7'\]\.forEach/);
});
