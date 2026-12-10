import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { computeTooltipPlacement } from '../src/ui/Tooltip.tsx';

test('#2979 ribbon portal menu z-index stays below tooltips and modals', () => {
  const cssPath = resolve(import.meta.dirname, '../src/ui/workspace-ia.css');
  const css = readFileSync(cssPath, 'utf8');
  const match = css.match(/\.ribbon-portal-menu\.rail-sublist\.ribbon-dropdown\s*\{[\s\S]*?z-index:\s*(\d+);/);
  assert.ok(match, 'expected z-index declaration on .ribbon-portal-menu.rail-sublist.ribbon-dropdown');
  const portalZ = Number(match[1]);
  assert.ok(portalZ > 30, `portal menu z-index (${portalZ}) must stay above panels/drawers (<= 30)`);
  assert.ok(portalZ < 50, `portal menu z-index (${portalZ}) must stay below Radix tooltip default z-50`);

  const tooltipSrc = readFileSync(resolve(import.meta.dirname, '../src/ui/Tooltip.tsx'), 'utf8');
  assert.match(tooltipSrc, /z-\[80\]/, 'TooltipContent must elevate tooltip above modals (70) and portal menus (40)');
});

test('#2979 computeTooltipPlacement opens portal dropdown tooltips beside the menu instead of covering sibling rows', () => {
  const menuBox = { left: 120, top: 118, right: 344, bottom: 260, width: 224, height: 142 };
  const bearingItem = { left: 126, top: 152, right: 338, bottom: 180, width: 212, height: 28 };

  const rightPlacement = computeTooltipPlacement({
    rawBox: bearingItem,
    portalMenuBox: menuBox,
    ribbonBottom: null,
    viewportWidth: 1440,
  });
  assert.equal(rightPlacement.side, 'right');
  assert.deepEqual(rightPlacement.box, {
    left: menuBox.left,
    top: bearingItem.top,
    width: menuBox.width,
    height: bearingItem.height,
  });

  // Near the right edge of the viewport, flip cleanly to the left of the portal menu
  const nearRightMenu = { left: 1180, top: 118, right: 1404, bottom: 260, width: 224, height: 142 };
  const rightColItem = { left: 1290, top: 184, right: 1398, bottom: 212, width: 108, height: 28 };
  const leftPlacement = computeTooltipPlacement({
    rawBox: rightColItem,
    portalMenuBox: nearRightMenu,
    ribbonBottom: null,
    viewportWidth: 1440,
  });
  assert.equal(leftPlacement.side, 'left');
  assert.deepEqual(leftPlacement.box, {
    left: nearRightMenu.left,
    top: rightColItem.top,
    width: nearRightMenu.width,
    height: rightColItem.height,
  });
});

test('#2979 computeTooltipPlacement preserves top ribbon and left rail anchoring', () => {
  const ribbonButton = { left: 200, top: 44, right: 264, bottom: 98, width: 64, height: 54 };
  const ribbonPlacement = computeTooltipPlacement({
    rawBox: ribbonButton,
    portalMenuBox: null,
    ribbonBottom: 120,
    viewportWidth: 1440,
  });
  assert.equal(ribbonPlacement.side, 'bottom');
  assert.equal(ribbonPlacement.box.height, 120 - 44 + 4);

  const leftRailItem = { left: 16, top: 200, right: 48, bottom: 232, width: 32, height: 32 };
  const railPlacement = computeTooltipPlacement({
    rawBox: leftRailItem,
    portalMenuBox: null,
    ribbonBottom: null,
    viewportWidth: 1440,
  });
  assert.equal(railPlacement.side, 'right');
  assert.deepEqual(railPlacement.box, { left: 16, top: 200, width: 32, height: 32 });
});
