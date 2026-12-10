import assert from 'node:assert/strict';
import test from 'node:test';
import { commands } from '@barocss/cad-model/app';
import {
  DOMAIN_INLINE_COMMAND_IDS,
  PARTS_DIRECT_IDS,
  PARTS_SPLITS,
  SOLID_CREATE_DIRECT_IDS,
  SOLID_EXTRUDE_SPLIT,
  SOLID_FACE_SPLIT,
  SOLID_FILLET_SPLIT,
  SOLID_LOFT_SPLIT,
  SOLID_MODIFY_DIRECT_IDS,
  SOLID_PRIMITIVE_IDS,
  SOLID_DOME_ID,
  SOLID_KNURL_ID,
  SOLID_THREAD_ID,
  SOLID_TRANSFORM_SPLIT,
} from '../src/app/designRibbonDomains.ts';
import { CONSTRUCTION_PLANE_COMMANDS } from '../src/app/modelRail.ts';
import { CAD_ICONS } from '../src/ui/cadIcons.tsx';
import { commandIconName } from '../src/ui/commandIcons.ts';
import { UI_ICONS } from '../src/ui/uiIcons.ts';

test('#1928 100% of registered cad-model commands are exposed in the Design Ribbon with resolved SVG icons', () => {
  const explicitRibbonIds = new Set<string>([
    'sketch',
    'sketch3d',
    ...SOLID_CREATE_DIRECT_IDS,
    ...SOLID_EXTRUDE_SPLIT.menuIds,
    ...SOLID_LOFT_SPLIT.menuIds,
    ...SOLID_PRIMITIVE_IDS,
    ...SOLID_FILLET_SPLIT.menuIds,
    ...SOLID_MODIFY_DIRECT_IDS,
    ...SOLID_FACE_SPLIT.menuIds,
    SOLID_THREAD_ID,
    SOLID_DOME_ID,
    SOLID_KNURL_ID,
    ...SOLID_TRANSFORM_SPLIT.menuIds,
    ...Object.values(DOMAIN_INLINE_COMMAND_IDS).flat(),
    ...PARTS_SPLITS.flatMap(s => s.menuIds),
    ...PARTS_DIRECT_IDS,
    ...CONSTRUCTION_PLANE_COMMANDS.map(c => c.id),
  ]);
  const autoGroups = new Set(['pattern', 'combine', 'inspect']);
  const assembleWorkspaceIds = new Set(['assembly-cut']);

  const hidden = commands
    .filter(c => !explicitRibbonIds.has(c.id) && !autoGroups.has(c.group) && !assembleWorkspaceIds.has(c.id))
    .map(c => c.id);
  assert.deepEqual(hidden, [], `commands missing from Design Ribbon: ${hidden.join(', ')}`);

  const unresolvedIcons: string[] = [];
  for (const c of commands) {
    const icon = c.icon;
    const resolved = icon?.startsWith('cad-') ? commandIconName(icon.slice(4), icon) : icon;
    const ok = Boolean(
      resolved && (resolved.startsWith('cad-') ? Object.hasOwn(CAD_ICONS, resolved) : Object.hasOwn(UI_ICONS, resolved)),
    );
    if (!ok) unresolvedIcons.push(`${c.id}(${icon} -> ${resolved})`);
  }
  assert.deepEqual(unresolvedIcons, [], `commands with unresolved icons: ${unresolvedIcons.join(', ')}`);

  // #1934 Variants launcher icon 'hub' must resolve cleanly in UI_ICONS
  assert.ok(Object.hasOwn(UI_ICONS, 'hub'), 'UI_ICONS must define hub icon for Variants launcher');
});
