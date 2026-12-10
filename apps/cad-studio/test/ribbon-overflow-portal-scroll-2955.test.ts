import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { starterDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import type { Ctx } from '@barocss/cad-model/app';
import {
  DOMAIN_RIBBON_GROUPS,
  PARTS_HARDWARE_IDS,
  PARTS_HARDWARE_SPLITS,
  PARTS_MECHANISM_IDS,
  PARTS_MECHANISM_SPLITS,
  PARTS_SPLITS,
  resolveCommandsById,
  type DesignRibbonDomainId,
  type RibbonSplitSpec,
} from '../src/app/designRibbonDomains.ts';
import { ModelTools } from '../src/ui/ModelTools.tsx';

function renderDesignDomain(ctx: Ctx, initialDomain: DesignRibbonDomainId): string {
  return renderToStaticMarkup(
    createElement(ModelTools, {
      workspace: 'Design',
      initialDomain,
      sketch: null,
      setSketch: () => {},
      clearSketchProfile: () => {},
      sketchWorkspace: { request: () => {}, rememberFocus: () => {} },
      command: {
        ctx,
        current: true,
        activeId: null,
        startTool: () => {},
        toolDragStart: () => {},
        toolDragEnd: () => {},
      },
      panels: {
        bomOpen: false,
        setBomOpen: () => {},
        rebuildOpen: false,
        setRebuildOpen: () => {},
        variantsOpen: false,
        setVariantsOpen: () => {},
      },
    }),
  );
}

test('#2955 dense Design Ribbon domains compact into semantic split dropdowns without dropping any command', () => {
  const allPartsSplits: readonly RibbonSplitSpec[] = [
    ...PARTS_SPLITS,
    ...PARTS_HARDWARE_SPLITS,
    ...PARTS_MECHANISM_SPLITS,
  ];
  const seenSplitIds = new Set<string>();
  for (const spec of allPartsSplits) {
    assert.ok(!seenSplitIds.has(spec.id), `duplicate split id ${spec.id}`);
    seenSplitIds.add(spec.id);
    assert.ok(spec.menuIds.includes(spec.primaryId), `split ${spec.id} primaryId must be in menuIds`);
    assert.equal(resolveCommandsById(spec.menuIds).length, spec.menuIds.length, `all commands in ${spec.id} must resolve`);
  }

  assert.deepEqual(
    PARTS_HARDWARE_SPLITS.flatMap(s => s.menuIds),
    [...PARTS_HARDWARE_IDS],
  );
  assert.deepEqual(
    PARTS_MECHANISM_SPLITS.flatMap(s => s.menuIds),
    [...PARTS_MECHANISM_IDS],
  );

  // Parts tab now has 10 domain split tiles instead of 22 flat tiles
  assert.ok(allPartsSplits.length <= 12, `expected <= 12 top-level domain tiles in Parts, got ${allPartsSplits.length}`);

  // Dense non-Solid/Parts domains stay compact (<= 11 domain tiles) while keeping 100% of ids
  for (const domain of ['surface', 'sheet', 'plastic', 'mesh', 'frames', 'subd'] as const) {
    const groups = DOMAIN_RIBBON_GROUPS[domain];
    let tileCount = 0;
    for (const group of groups) {
      if (group.items) {
        const flatFromItems: string[] = [];
        for (const item of group.items) {
          tileCount += 1;
          if (typeof item === 'string') {
            flatFromItems.push(item);
          } else {
            assert.ok(!seenSplitIds.has(item.id), `duplicate split id ${item.id}`);
            seenSplitIds.add(item.id);
            assert.ok(item.menuIds.includes(item.primaryId), `split ${item.id} primaryId must be in menuIds`);
            flatFromItems.push(...item.menuIds);
          }
        }
        assert.deepEqual(flatFromItems, [...group.ids], `${domain}/${group.label} items must cover group.ids exactly`);
      } else {
        tileCount += group.ids.length;
      }
    }
    assert.ok(tileCount <= 11, `expected <= 11 domain tiles in ${domain}, got ${tileCount}`);
  }
});

test('#2955 Design Ribbon renders scrollable viewport wrapper, split carets on Parts/Sheet/Plastic/Surface, and portal menu CSS', () => {
  const doc = starterDoc();
  const ev = evaluateDoc(doc, 0);
  assert.ok(ev.ok);
  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { faces: [], edges: [], bodies: [] } };

  for (const domain of ['parts', 'sheet', 'plastic', 'surface'] as const) {
    const html = renderDesignDomain(ctx, domain);
    assert.match(html, /ribbon-command-viewport/, `${domain} ribbon must wrap row in ribbon-command-viewport`);
    assert.match(html, /ribbon-command-row/, `${domain} ribbon must include ribbon-command-row`);
    assert.match(html, /ribbon-split-caret/, `${domain} ribbon must render split dropdown carets`);
    assert.match(html, /<div class="ribbon-group-footer">Transform &amp; Bool<\/div>/, `${domain} ribbon must keep Transform & Bool`);
    assert.match(html, /<div class="ribbon-group-footer">Construct<\/div>/, `${domain} ribbon must keep Construct`);
  }

  const cssPath = resolve(import.meta.dirname, '../src/ui/workspace-ia.css');
  const css = readFileSync(cssPath, 'utf8');
  assert.match(css, /\.ribbon-command-viewport\s*\{[\s\S]*overflow:\s*hidden;/);
  assert.match(css, /\.ribbon-command-row\s*\{[\s\S]*overflow-x:\s*auto;/);
  assert.match(css, /\.ribbon-scroll-btn\s*\{/);
  assert.match(css, /\.ribbon-portal-menu\.rail-sublist\.ribbon-dropdown\s*\{[\s\S]*position:\s*fixed;/);
});
