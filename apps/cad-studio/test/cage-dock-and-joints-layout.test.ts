import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import type { PartInstance } from '@barocss/cad-model/doc';
import { BASE } from '@barocss/cad-model/assembly';
import type { JointTree } from '@barocss/cad-model/robot';
import { JointsPanel } from '../src/ui/JointsPanel';
import { shouldAutoExpandDockForInspect } from '../src/app/workspaceIa';

const studioRoot = resolve(import.meta.dirname, '..');

test('useStudioSessionController auto-expands the Inspector dock when entering SubD cage edit mode', () => {
  const src = readFileSync(resolve(studioRoot, 'src/app/controllers/useStudioSessionController.ts'), 'utf8');
  assert.match(src, /const cageActive = cageEd\.session !== null;/);
  assert.match(src, /shouldAutoExpandDockForInspect\(prev, cageActive\)/);
  assert.equal(shouldAutoExpandDockForInspect(false, true), true);
  assert.equal(shouldAutoExpandDockForInspect(true, true), false);
});

test('CagePanel pins Undo/Redo/Cancel/Done in a sticky bottom footer', () => {
  const src = readFileSync(resolve(studioRoot, 'src/ui/CagePanel.tsx'), 'utf8');
  assert.match(src, /cage-panel-footer sticky bottom-0/);
});

test('JointsPanel splits joint link header from limits sub-line so names stay single-line', () => {
  const tree: JointTree = {
    base: BASE,
    links: [
      { id: BASE, name: 'Base part', part: null },
      { id: 'a', name: 'a', part: 'a' },
    ],
    joints: [{
      key: 'j1',
      parent: BASE,
      child: 'a',
      type: 'revolute',
      axis: [0, 0, 1],
      origin: [0, 0, 0],
      mates: ['m1'],
      limit: { lower: -2.61799, upper: 2.61799, effort: 2, velocity: Math.PI },
    }],
    loops: [],
    problems: [],
  };
  const instances = [{ id: 'a', name: 'a' }] as unknown as PartInstance[];
  const html = renderToStaticMarkup(createElement(JointsPanel, {
    tree,
    instances,
    values: { j1: 0 },
    playing: null,
    gears: [],
    onBase: () => {},
    onValue: () => {},
    onHome: () => {},
    onPlay: () => {},
  }));
  assert.match(html, /class="kv gap-2"><span class="min-w-0 truncate">Base part → a<\/span><b class="shrink-0 whitespace-nowrap">Revolute \+Z<\/b><\/div>/);
  assert.match(html, /class="muted text-\[11px\] leading-snug">[^<]*-150°/);
});
