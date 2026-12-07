import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.browser';
import {
  TEMPLATE_CATEGORY_TABS,
  countTemplateCategories,
  filterTemplateGalleryItems,
  templateMetaForEntry,
  templateMetaForRobot,
  type TemplatePreviewKind,
} from '../src/ui/templateGalleryCatalog.ts';
import { TemplatePreviewArtwork } from '../src/ui/TemplatePreviewArtwork.tsx';

const SAMPLE_CATALOG = [
  templateMetaForEntry('CNC Bearing Flange Hub', 'Stepped hub, Ø22 ISO 608 bearing bore & 4×M6 bolt circle', 'parametric'),
  templateMetaForEntry('Finned Thermal Heatsink', '8-fin linear pattern cooling array on bolted spreader base', 'parametric'),
  templateMetaForEntry('Process Plant Piping & HVAC Skid', '52-solid steel rack, pump, HX vessel & smooth revolved 90° NURBS elbows', 'assemblies'),
  templateMetaForEntry('6-DOF Industrial Robot Arm', 'UR5e-style 7-solid articulated arm with coaxial wrist & tool flange', 'assemblies'),
  templateMetaForRobot('scara', 'SCARA arm', 'Two arms about vertical axes and a sliding Z quill'),
  templateMetaForEntry('Empty part', 'Blank parametric part workspace', 'starters'),
  templateMetaForEntry('My Custom Bracket', 'Saved locally in this browser', 'starters'),
];

test('#1807 Template Gallery catalog assigns accurate visual previews, badges, and category counts', () => {
  assert.equal(TEMPLATE_CATEGORY_TABS.length, 5);
  const counts = countTemplateCategories(SAMPLE_CATALOG);
  assert.deepEqual(counts, {
    all: 7,
    parametric: 2,
    assemblies: 2,
    robots: 1,
    starters: 2,
  });
  assert.equal(SAMPLE_CATALOG[0].primaryBadge, '6 params · CNC');
  assert.equal(SAMPLE_CATALOG[0].previewKind, 'flange-hub');
  assert.equal(SAMPLE_CATALOG[2].primaryBadge, '52 solids · NURBS');
  assert.equal(SAMPLE_CATALOG[4].previewKind, 'robot-scara');
  assert.equal(SAMPLE_CATALOG[6].previewKind, 'saved');
});

test('#1807 filterTemplateGalleryItems filters by category and multi-token search query', () => {
  const onlyParametric = filterTemplateGalleryItems(SAMPLE_CATALOG, 'parametric', '');
  assert.deepEqual(onlyParametric.map(i => i.name), ['CNC Bearing Flange Hub', 'Finned Thermal Heatsink']);

  const searchPiping = filterTemplateGalleryItems(SAMPLE_CATALOG, 'all', 'piping elbow');
  assert.deepEqual(searchPiping.map(i => i.name), ['Process Plant Piping & HVAC Skid']);

  const searchCnc = filterTemplateGalleryItems(SAMPLE_CATALOG, 'parametric', 'iso 608 flange');
  assert.deepEqual(searchCnc.map(i => i.name), ['CNC Bearing Flange Hub']);

  const searchRobot = filterTemplateGalleryItems(SAMPLE_CATALOG, 'robots', 'quill');
  assert.deepEqual(searchRobot.map(i => i.name), ['SCARA arm']);

  const noMatch = filterTemplateGalleryItems(SAMPLE_CATALOG, 'assemblies', 'heatsink');
  assert.equal(noMatch.length, 0);
});

test('#1807 TemplatePreviewArtwork renders crisp SVG previews for every template visual family', () => {
  const kinds: TemplatePreviewKind[] = [
    'empty', 'plate-hole', 'flange-hub', 'bulkhead', 'heatsink', 'manifold',
    'robot-arm', 'piping-skid', 'fairing', 'mold', 'diffuser', 'shaft-bearing',
    'robot-2r', 'robot-scara', 'robot-6r', 'robot-gantry', 'robot-pantilt',
    'robot-gripper', 'robot-fourbar', 'robot-gear', 'saved',
  ];
  for (const kind of kinds) {
    const html = renderToStaticMarkup(createElement(TemplatePreviewArtwork, { kind }));
    assert.ok(html.startsWith('<svg') && html.includes('viewBox="0 0 240 132"'), `Expected valid SVG for ${kind}`);
  }
});
